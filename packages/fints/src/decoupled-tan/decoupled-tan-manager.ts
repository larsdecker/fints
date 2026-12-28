import { DecoupledTanState, DecoupledTanStatus, DecoupledTanConfig } from "./types";
import { DecoupledTanError } from "../errors/decoupled-tan-error";
import { Dialog } from "../dialog";
import { HKTAN, HKVPA, Segment } from "../segments";
import { Response } from "../response";
import { TanMethod } from "../tan-method";
import { Request } from "../request";
import { escapeFinTS } from "../utils";

/**
 * FinTS return code constants for decoupled TAN authentication
 */
const RETURN_CODE_TAN_REQUIRED = "0030"; // Order received - TAN/Security clearance required
const RETURN_CODE_PENDING_CONFIRMATION = "3956"; // Strong customer authentication pending

/**
 * HKTAN process type for decoupled TAN status polling
 */
// FinTS 3.0 Security PIN/TAN spec §TAN-Prozess=S: status polling for decoupled TAN
const HKTAN_PROCESS_DECOUPLED_STATUS = "S";

/**
 * Default configuration for decoupled TAN
 */
const DEFAULT_CONFIG: Required<DecoupledTanConfig> = {
    maxStatusRequests: 60,
    waitBeforeFirstStatusRequest: 2000,
    waitBetweenStatusRequests: 2000,
    totalTimeout: 5 * 60 * 1000, // 5 minutes
};

/**
 * Callback function for status updates during polling
 */
export type DecoupledTanStatusCallback = (status: DecoupledTanStatus) => void | Promise<void>;

/**
 * Manages the lifecycle of a decoupled TAN (asynchronous authentication) process.
 *
 * Implements the FinTS 3.0 Security Sicherheitsverfahren PINTAN specification for
 * decoupled TAN authentication (tanProcess="2"), where transaction approval happens
 * asynchronously on a separate device (e.g., mobile banking app).
 *
 * **FinTS Specification Reference:**
 * - Document: "Sicherheitsverfahren PINTAN" Version 3.0
 * - Section: "Zwei-Schritt-TAN-Verfahren" (Two-Step TAN Procedure)
 * - Process: tanProcess="2" (Decoupled/Asynchronous)
 *
 * **Key Features:**
 * - Automatic polling with configurable fixed intervals
 * - State machine for TAN lifecycle (INITIATED → CHALLENGE_SENT → PENDING_CONFIRMATION → CONFIRMED)
 * - Configurable timeout handling
 * - Server-provided timing parameters from HITANS segment
 * - User cancellation support
 *
 * **Return Code Handling:**
 * - "0030": Order received - TAN/Security clearance required
 * - "3956": Strong customer authentication pending
 * - "3076": PSD2 Strong Customer Authentication required
 *
 * @see https://www.hbci-zka.de/ for FinTS specification documentation
 */
export class DecoupledTanManager {
    private status: DecoupledTanStatus;
    private config: Required<DecoupledTanConfig>;
    private dialog: Dialog;
    private tanMethod?: TanMethod;
    private cancelled = false;
    private startTime: Date;
    private timeoutHandle?: ReturnType<typeof setTimeout>;
    private isPolling = false;

    constructor(
        transactionReference: string,
        challengeText: string,
        dialog: Dialog,
        config?: DecoupledTanConfig,
        tanMethod?: TanMethod,
    ) {
        this.dialog = dialog;
        this.tanMethod = tanMethod;
        this.startTime = new Date();

        // Merge config with defaults, preferring server-provided values from TanMethod
        this.config = {
            ...DEFAULT_CONFIG,
            ...config,
        };

        // Override with server-provided values if available.
        // HITANS timing fields are in seconds; convert to ms for internal use.
        if (tanMethod) {
            if (tanMethod.decoupledMaxStatusRequests !== undefined) {
                this.config.maxStatusRequests = tanMethod.decoupledMaxStatusRequests;
            }
            if (tanMethod.decoupledWaitBeforeFirstStatusRequest !== undefined) {
                this.config.waitBeforeFirstStatusRequest = tanMethod.decoupledWaitBeforeFirstStatusRequest * 1000;
            }
            if (tanMethod.decoupledWaitBetweenStatusRequests !== undefined) {
                this.config.waitBetweenStatusRequests = tanMethod.decoupledWaitBetweenStatusRequests * 1000;
            }
        }

        this.status = {
            state: DecoupledTanState.INITIATED,
            transactionReference,
            challengeText,
            statusRequestCount: 0,
            maxStatusRequests: this.config.maxStatusRequests,
            startTime: this.startTime,
        };
    }

    /**
     * Get the current status
     */
    public getStatus(): DecoupledTanStatus {
        return { ...this.status };
    }

    /**
     * Check if the process is still active
     */
    public isActive(): boolean {
        return (
            this.status.state === DecoupledTanState.INITIATED ||
            this.status.state === DecoupledTanState.CHALLENGE_SENT ||
            this.status.state === DecoupledTanState.PENDING_CONFIRMATION
        );
    }

    /**
     * Cancel the decoupled TAN process
     */
    public cancel(): void {
        this.cancelled = true;
        if (this.timeoutHandle) {
            clearTimeout(this.timeoutHandle);
            this.timeoutHandle = undefined;
        }
        this.updateState(DecoupledTanState.CANCELLED);
    }

    /**
     * Start the polling process and wait for confirmation
     */
    public async pollForConfirmation(statusCallback?: DecoupledTanStatusCallback): Promise<Response> {
        // Prevent multiple simultaneous polling attempts
        if (this.isPolling) {
            throw new Error("Polling is already in progress. Cannot start a new polling session.");
        }

        this.isPolling = true;

        // Set state to CHALLENGE_SENT
        this.updateState(DecoupledTanState.CHALLENGE_SENT);
        if (statusCallback) {
            await statusCallback(this.getStatus());
        }

        // Set up total timeout
        const timeoutPromise = new Promise<never>((_, reject) => {
            this.timeoutHandle = setTimeout(() => {
                // Check if already cancelled to avoid race condition
                if (!this.cancelled) {
                    this.updateState(DecoupledTanState.TIMED_OUT, "Total timeout exceeded");
                    reject(
                        new DecoupledTanError(
                            `Decoupled TAN timed out after ${this.config.totalTimeout}ms`,
                            this.getStatus(),
                        ),
                    );
                }
            }, this.config.totalTimeout);
        });

        try {
            // Wait before first status request
            await this.wait(this.config.waitBeforeFirstStatusRequest);

            // Start polling
            this.updateState(DecoupledTanState.PENDING_CONFIRMATION);
            if (statusCallback) {
                await statusCallback(this.getStatus());
            }

            const response = await Promise.race([this.pollLoop(statusCallback), timeoutPromise]);

            // Clear timeout
            if (this.timeoutHandle) {
                clearTimeout(this.timeoutHandle);
                this.timeoutHandle = undefined;
            }

            this.updateState(DecoupledTanState.CONFIRMED);
            if (statusCallback) {
                await statusCallback(this.getStatus());
            }

            return response;
        } catch (error) {
            // Clear timeout
            if (this.timeoutHandle) {
                clearTimeout(this.timeoutHandle);
                this.timeoutHandle = undefined;
            }
            throw error;
        } finally {
            this.isPolling = false;
        }
    }

    /**
     * Main polling loop
     */
    private async pollLoop(statusCallback?: DecoupledTanStatusCallback): Promise<Response> {
        while (this.isActive()) {
            // Check if cancelled first
            if (this.cancelled) {
                throw new DecoupledTanError("Decoupled TAN cancelled by user", this.getStatus());
            }

            // Check if we've exceeded max status requests
            if (this.status.statusRequestCount >= this.config.maxStatusRequests) {
                this.updateState(DecoupledTanState.FAILED, "Maximum status requests exceeded");
                throw new DecoupledTanError("Maximum status requests exceeded", this.getStatus());
            }

            // Make status request
            try {
                const response = await this.checkStatus();

                // Check response for confirmation or error codes
                const returnValues = response.returnValues();

                // FinTS Return Codes (per FinTS 3.0 PINTAN specification):
                // - "0030": "Order received - TAN/Security clearance required"
                //   This code indicates the server accepted the order but needs TAN confirmation.
                //   It's a success code (0xxx range) that triggers TAN requirement.
                //
                // - "3956": "Strong customer authentication necessary"
                //   This warning code (3xxx range) indicates the decoupled TAN process is still
                //   pending user confirmation on their trusted device (e.g., mobile app).
                //   The client must continue polling until this code disappears.
                //
                // - "3076": "Strong customer authentication necessary (PSD2)"
                //   Similar to 3956, indicates SCA is required per PSD2 regulations.
                //   Used to detect initial decoupled TAN requirement.

                // Check for confirmation: 0030 present WITHOUT 3956 means TAN was approved
                // If 3956 is still present, authentication is pending and we must continue polling
                if (returnValues.has(RETURN_CODE_TAN_REQUIRED) && !returnValues.has(RETURN_CODE_PENDING_CONFIRMATION)) {
                    // TAN confirmed - increment counter and return
                    this.status.statusRequestCount++;
                    return response;
                }

                // Check for still pending: 3956 means user hasn't approved yet
                // Continue polling until user confirms in their banking app
                if (returnValues.has(RETURN_CODE_PENDING_CONFIRMATION)) {
                    // Still pending - increment counter and continue polling
                    this.status.statusRequestCount++;
                    if (statusCallback) {
                        await statusCallback(this.getStatus());
                    }
                    await this.wait(this.config.waitBetweenStatusRequests);
                    continue;
                }

                // Check for errors, 3945 means that the bank refuses the approval
                if (!response.success || returnValues.has("3945")) {
                    const errorMessages = response.errors.join(", ") || "3945 Approval refused";
                    this.status.statusRequestCount++;
                    this.updateState(DecoupledTanState.FAILED, errorMessages);
                    throw new DecoupledTanError(`Server error: ${errorMessages}`, this.getStatus());
                }

                // Unexpected response, treat as confirmation
                this.status.statusRequestCount++;
                return response;
            } catch (error) {
                if (error instanceof DecoupledTanError) {
                    throw error;
                }
                // Other errors (network, etc.)
                this.updateState(DecoupledTanState.FAILED, String(error));
                throw new DecoupledTanError(`Error during polling: ${error}`, this.getStatus());
            }
        }

        // If we exit the loop and weren't cancelled, something unexpected happened
        if (this.cancelled) {
            throw new DecoupledTanError("Decoupled TAN cancelled by user", this.getStatus());
        }
        throw new DecoupledTanError("Polling loop exited unexpectedly", this.getStatus());
    }

    /**
     * Make a single status check request
     *
     * Note: This uses segNo=3 as the HKTAN status request is typically the first business
     * segment after the dialog headers (HNHBK, HNVSK). While the exact segment number may
     * vary in different contexts, segNo=3 is the standard position for standalone HKTAN
     * status requests in the decoupled TAN flow.
     */
    private async checkStatus(): Promise<Response> {
        const version = this.dialog.hktanVersion >= 7 ? 7 : this.dialog.hktanVersion;
        const { vopIdForTan } = this.dialog;
        const segments: Segment<any>[] = [
            // The payee is confirmed together with the first status request.
            ...(vopIdForTan ? [new HKVPA({ segNo: 3, vopId: vopIdForTan })] : []),
            new HKTAN({
                segNo: vopIdForTan ? 4 : 3,
                version,
                process: HKTAN_PROCESS_DECOUPLED_STATUS,
                aref: escapeFinTS(this.status.transactionReference),
            }),
        ];

        const { blz, name, pin, systemId, dialogId, msgNo, tanMethods } = this.dialog;

        // Create a proper Request instance instead of using a plain object
        const request = new Request({
            blz,
            name,
            pin,
            systemId,
            dialogId,
            msgNo,
            segments,
            tanMethods,
        });

        // Send the request using the dialog's connection
        const response = await this.dialog.connection.send(request);

        // Keep dialog state in sync (dialog.send() is not used here to avoid TanRequiredError on 0030)
        this.dialog.dialogId = response.dialogId;
        this.dialog.msgNo++;
        this.dialog.vopIdForTan = undefined;
        if (response instanceof Response && response.success) {
            this.dialog.updateParameters(response);
        }

        return response;
    }

    /**
     * Update the state
     */
    private updateState(state: DecoupledTanState, errorMessage?: string): void {
        this.status.state = state;
        if (errorMessage) {
            this.status.errorMessage = errorMessage;
        }
    }

    /**
     * Wait for a specified duration
     */
    private async wait(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }
}
