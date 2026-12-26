# Copy Rules files

Export creates `kosaji-copy-rules-settings-YYYY-MM-DD.json` (local date) through
Chrome's download UI. Chrome determines the download directory and any handling
of an existing filename. This is a Copy Rules backup, not a full-extension backup.

Import accepts one JSON object (a leading UTF-8 BOM is accepted), not CSV or a
JSON array. Prefer an export from the settings page. A minimal example is:

```json
{
  "enabled": true,
  "guardBeforeSend": false,
  "showStatus": true,
  "rules": [
    {
      "id": "example-bcc",
      "enabled": true,
      "mode": "bcc",
      "recipient": "archive@example.com"
    }
  ]
}
```

`rules` is an array of rule objects. Use `cc` or `bcc` for `mode`; an omitted or
unrecognized mode normalizes to `bcc`. `recipientType: "self"` uses the current
Gmail account and does not need a recipient address. An optional `accountEmail`
restricts the rule to that account; omission or blank applies everywhere. If the
account cannot be recognized, Self and account-scoped rules cannot be applied.
Addresses retain local-part spelling, but duplicate comparisons are
case-insensitive. A `mailto:` link must resolve to one distinct address across
its main address and any `to`, `cc` and `bcc` fields. Both `+` and `%2B` retain
plus tags such as `archive+work@example.com`. Check previously saved rules if
you pasted a tagged address from a link, as a missing tag cannot be recovered
automatically.

IDs are internal rule identities, not Gmail message IDs:
missing, duplicate or invalid IDs are replaced. Valid IDs contain 1–80 ASCII
letters, digits, underscores or hyphens.

Missing top-level settings default to `enabled: true`, `guardBeforeSend: false`,
`showStatus: true`, and an empty rule list. In particular, importing `{}` clears
the rules. A nonempty object must contain at least one recognized setting.
Use strings for addresses, recipient types and modes. Use booleans for switches.
The importer also accepts 0, 1 and their equivalent string forms. Invalid field
types such as `"rules": null` stop the import and leave saved rules unchanged.

Import replaces and saves settings immediately. Export a backup first. If
settings change in another window while the file is being read, the import
stops. Review the changes before selecting the file again.

The selected file must be at most 65,536 bytes. Separately, the normalized Chrome
sync entry (including its storage key) must fit the 7,600-byte application limit.
Invalid nonempty recipient/account addresses reject the import. Cleanup removes
empty rules, merges rules with the same account/mode/recipient (enabled if any
copy is enabled), and keeps only the first 50 distinct valid rules. The import
status reports removals. Export validates the current editor values and preserves
incomplete blank rows; importing that export can remove those blank rows.

Import/export does not add recipients to a message by itself or send email.
The optional send guard is off by default. Review imported rules before using
real compose windows.
