# Editors Dashboard

Internal dashboard for the creative team. Reads Google Sheets and shows, for any date range:

- **Overview**: scripts assigned and videos delivered, with a 6-month trend
- **Copywriters**: scripts made per copywriter (ad tracker sheet: `Script By` + column A date)
- **Editors**: videos made per editor (creatives sheets: Editor column + date; only videos named *Main*, never *cut*)

No dependencies, just Node 18+.

## Run

```bash
cp .env.example .env     # then fill in the three sheet ids
node server.js           # http://localhost:3000 (or the PORT in .env)
```

Sheets must be shared "Anyone with the link can view", or use a Google service account
(`GOOGLE_SERVICE_ACCOUNT_FILE`) to keep them private.

## Counting rules

- Date filter (presets or custom range) drives every number. No weekly breakdown.
- Editors: rows whose name says *Main*; anything containing *cut* is skipped.
- Copywriters: every tracker row dated in the range, from the AT and LUMUS tabs.
- People on the roster always show; other names found in the sheets are added automatically.

## Meta performance

Built but switched off. Set `META_ENABLED=1` and `META_ACCESS_TOKEN` to turn it on.

## Security

`.env` and service-account keys are git-ignored. Do not commit them. Keep this repository private:
it describes internal sheets and team members.
