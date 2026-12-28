/**
 * Format a date as "yyyy-MM-ddTHH:mm:ss.SSS" in the local time zone, unlike `Date.toISOString()`, which uses UTC.
 *
 * @throws If the date is missing or invalid.
 */
export function toLocalIsoString(date: Date): string {
    // Also supports timestamps and strings, which can be passed by applications not using TypeScript.
    const local = new Date(date ?? NaN);
    if (isNaN(local.getTime())) {
        throw new RangeError("Invalid time value");
    }
    const pad = (value: number, length = 2) => String(value).padStart(length, "0");
    const day = [pad(local.getFullYear(), 4), pad(local.getMonth() + 1), pad(local.getDate())].join("-");
    const time = [pad(local.getHours()), pad(local.getMinutes()), pad(local.getSeconds())].join(":");
    return `${day}T${time}.${pad(local.getMilliseconds(), 3)}`;
}

/**
 * Parse a date formatted as "yyyyMMdd" to midnight in the local time zone.
 *
 * @return An invalid date if the string has another format or the day does not exist.
 */
export function parseCompactDate(str: string): Date {
    const match = str.match(/^(\d{4})(\d{2})(\d{2})\s*$/);
    if (!match) {
        return new Date(NaN);
    }
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(0);
    date.setFullYear(year, month - 1, day);
    date.setHours(0, 0, 0, 0);
    // Days which do not exist, like February 30th, are moved to the next month by JavaScript.
    return date.getMonth() === month - 1 && date.getDate() === day ? date : new Date(NaN);
}
