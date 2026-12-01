# Dev auth origin verification

The development and production builds were tested on the same dev machine.

| Build | Request origin | Result |
| --- | --- | --- |
| Development | Localhost with a different port | Accepted |
| Development | IPv4 loopback with a different port | Accepted |
| Production | Configured application origin | HTTP 200 |
| Production | Localhost with a different port | HTTP 403, `INVALID_ORIGIN` |
| Production | IPv4 loopback | HTTP 403, `INVALID_ORIGIN` |
| Production | Origin containing user information | HTTP 403, `INVALID_ORIGIN` |

This summary omits request bodies, account details, and machine-specific information.
