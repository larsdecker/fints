# Schemas for FinTS 4.1

The official schemas of FinTS 4.1 are only available to the banks. These ones were written for the tests of this library,
based on the public documents of the specification (fints.org): XML-Syntax 4.1 FV (2018-02-23), Security PIN/TAN,
Data Dictionary (2017-10-06) and Messages (2016-07-25).

They only cover the messages, orders and structures used by the library. The following details are not visible in the
documents and therefore assumptions:

- `ChallengeRequest` contains only an `XPath`, `SignerInfo` contains the signers and the flag `SigsNotComplete`.
- `Response`, `ResponseState` and `ParameterData` belong to the namespace of the messages.
- The parameters of payments (`*_Param`) are not checked, their content is not shown.
- `DisplayText` of the TAN procedures is missing.

The specification leaves these points of the procedure open, the library handles them as follows:

- The request for a challenge refers to the login or the order, the TAN itself to the body of the message.
- The TAN methods of the user are requested with the security function `999`, like in FinTS 3.0.
- Payments are always submitted for approval, unless the parameters of the bank exclude it. The bank then decides whether
  a TAN is necessary. Queries are only submitted for approval if the parameters demand it.
