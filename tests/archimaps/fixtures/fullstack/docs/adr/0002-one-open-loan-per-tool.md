# 2. The database guarantees one open loan per tool

A partial unique index allows a single open loan per tool. The use case also locks the tool row, so the second person gets a message instead of an error.
