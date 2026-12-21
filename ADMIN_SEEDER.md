# Manual Admin Bootstrap Seeder

DealOnIt does not create an administrator automatically. Setting environment
variables alone does not create, promote, or modify any account, and there is no
public endpoint for self-promotion. The only supported bootstrap path is the
explicit manual command below.

## Required environment variables

Provide these in `dealOnIt-main/.env` (or the runtime environment) before
running the command:

- `MONGO_URI` — target MongoDB connection string.
- `ADMIN_NAME` — administrator display name (required, trimmed).
- `ADMIN_EMAIL` — administrator email address (required, validated, trimmed and
  lowercased).
- `ADMIN_PASSWORD` — administrator password (required, at least 6 characters,
  matching the registration password minimum). Do not commit real credentials.

`.env.example` contains only empty placeholders.

## Run explicitly

From `dealOnIt-main`:

```bash
npm run seed:admin
```

The command is not part of `npm start`, `npm run dev`, server startup, container
startup, deployment hooks, or any automatic initialization step.

## Behavior and safety guarantees

- Existing account found for the email:
  - If it is already an admin (case-insensitive role check), the script exits
    successfully without making changes.
  - If it is a non-admin account, the script refuses to modify it, exits with a
    non-zero status code, and reports that manual authorization is required.
    Promote an existing user only through a controlled database/operations
    process after verifying their identity.
- New account: created with the supplied name, email and password, `role:
  "admin"`, `emailVerified: true`, and the `emailVerifiedAt` timestamp. The
  existing `User` model pre-save hook hashes the password; the seeder never logs
  credentials or saves a plaintext password itself.
- Duplicate-key races are handled safely and never create or overwrite a second
  account.
- The database connection is always closed in a `finally` block.
- Blocked configurations (missing/invalid environment variables or missing
  `MONGO_URI`) exit with a non-zero status before connecting to MongoDB.

## Security notes

- Never commit `.env` files or real admin credentials.
- Prefer running the seeder from a trusted operator machine or secure job with
  access limited to the target database.
- Rotate the initial admin password using the normal authentication/operations
  process if it was shared during handover.
- Back up the target database before running any administrative command against
  production data.
