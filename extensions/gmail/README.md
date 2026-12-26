# Kosaji Mail

Load this directory in Chrome for Gmail safety controls, recipient checks and optional reply tools. Open settings to choose which features to enable. Review every generated reply, attachment and recipient before sending.

- [Local reply helper](prototype/ai-reply/README.md)
- [Calendar registration](docs/CALENDAR_REGISTRATION.md)
- [GitHub reactions](docs/GITHUB_REACTIONS.md)
- [Copy rules](docs/COPY_RULES_FILES.md)
- [Privacy](PRIVACY.md)

## Reply View

By default, Kosaji shows the subject field when you choose **Reply** or **Reply all**. It also expands quoted text in drafts. You can turn either action off under **Reply View** in the extension popup or settings. Opening the field leaves the subject unchanged. Editing it can start a new conversation.

If you start typing or move to a recipient field while the reply menu loads, Kosaji stops opening the subject for that draft. To show it yourself, open Gmail’s reply menu and choose **Edit subject**. If a saved preference is unreadable, Kosaji pauses the affected action. Check the switches in settings, save them and reload Gmail.
