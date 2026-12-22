# 1. Borrowing rules are pure functions

`src/domain` never imports the database, the framework or the clock. Use cases in `src/server` read the data, ask the domain for a decision and write the result.

Why: limits and fees change often, and they must be testable to the minute without a database.
