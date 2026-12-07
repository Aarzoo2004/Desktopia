# Contributing

DiskScan is a personal project that is being prepared for GitHub. It is **not** production software, and the code is
changing quickly, so please open an issue to discuss an idea before sending a large change.

## License

**No license has been chosen yet.** Without a license, the default is "all rights reserved": nobody else may copy,
modify or redistribute the code, and contributions cannot be accepted cleanly. The owner needs to pick one before the
repository is made public. Nothing in this repository should be read as granting any license, and this file does not
pick one. (Common choices to consider: MIT or Apache-2.0 for permissive reuse, GPL-3.0 for copyleft. That is the
owner's decision, and the licenses of the images in `frontend/public/` and of any third-party assets must be checked
too.)

Once a license exists, a `LICENSE` file belongs at the repository root and this section should be replaced by a
one-line statement.

## Ground rules for any change

1. **Read-only is a feature.** Nothing in the scanner, scripts, database roles or chatbot may delete, move, rename or
   modify user files. Do not add a tool that does.
2. **No secrets, no personal data.** Never commit keys, tokens, passwords, `.env.local`, `scripts/supabase.key`,
   `scripts/supabase.config.json`, scan reports, catalogs, real folder paths, real file names or real document text.
   Use placeholders such as `YOUR_PROJECT_REF` and `<your-email>`. Test fixtures must be synthetic.
3. **Keep the layers in their lanes.** The frontend only knows backend names through
   `frontend/src/data/live/rpcMap.ts`. The chat webhook's Code nodes live in `n8n/dev/code/*.js` and are embedded by the
   generators; do not hand-edit the generated nodes in the workflow JSON.
4. **Tests.** Add or update tests with the change and run the relevant suites ([docs/testing.md](docs/testing.md)).
   Tests must stay read-only and must never touch real drives or a real Supabase project.
5. **SQL files** are numbered, re-runnable (`create or replace`, `if not exists`) and have a rollback when they change
   existing behaviour. New files get the next number and a header saying what to run before them.
6. **Docs.** Update the relevant page in `docs/` when behaviour changes, and mark anything you could not verify.

## Development setup

See [docs/setup.md](docs/setup.md). For frontend-only work you do not need Supabase or n8n: `npm run dev` runs on mock
data and `npm run dev:fixtures` runs the live code path on synthetic fixtures.

## Reporting a security problem

Do not open a public issue with real keys, tokens or paths in it. Describe the problem without secrets and, once a
contact method exists, use it. (No security contact has been set up yet: **owner to add one**.)
