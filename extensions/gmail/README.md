# Kosaji Mail

Load this directory in Chrome for Gmail safety controls, recipient checks and optional reply tools. Open settings to choose which features to enable. Review every generated reply, attachment and recipient before sending.

- [Local reply helper](prototype/ai-reply/README.md)
- [Calendar registration](docs/CALENDAR_REGISTRATION.md)
- [GitHub reactions](docs/GITHUB_REACTIONS.md)
- [Copy rules](docs/COPY_RULES_FILES.md)
- [Privacy](PRIVACY.md)

## Keeping the inbox steady

In settings under **Core Guard**, turn on **Hold new inbox rows until loaded** to keep new mail from shifting the visible list while you work. Each Gmail tab shows its own count above the inbox. Choose **Load** with the mouse or keyboard to reveal the messages in that tab.

With the default row protections, wait briefly after loading and move the pointer to the message you want before deleting or archiving it. If Kosaji cancels an action, check the row and try again.

Turning off the hold setting reveals all held messages. Kosaji also releases messages if Gmail removes the Load controls, reuses a row for another conversation or moves it to another list. Large batches can appear immediately.

## Checking CC and BCC before sending

In **Copy Rules**, turn on **Verify copy rules before sending** to check configured recipients when you click **Send** or use Gmail’s send shortcut. This extra check is off by default. If a required address is missing, Kosaji tries to add it and continues the send once Gmail confirms the recipient.

Kosaji stops the pending send if it detects a change to the To addresses, message body, subject or signed-in account during that check. Review the draft and the recipients already added, then send again. If Gmail still shows an address as unfinished text, finish entering it or remove it before retrying. Release the send shortcut before trying again. Holding Ctrl+Enter or ⌘+Enter won’t repeat a guarded send.

If **Schedule send** is blocked while several drafts are open, focus the intended draft and reopen its send menu. Kosaji needs to identify the draft before it can check the recipients.

## Choosing files for a reply

With the [local reply helper](prototype/ai-reply/README.md) connected to Gmail, you can ask **Draft reply** to find and attach files from earlier mail. Include the document name, sender or approximate date. If the helper cannot decide which files match, review the sender and date under **Select files to attach**, check the files you want and choose **Draft reply** again. You can select up to five files totaling 20 MB.

If a choice changes or Gmail cannot confirm an upload, check the draft before retrying. Files already uploaded stay in the draft. If a file with the same name is already there, check which version you need before replacing it.

## Reply View

By default, Kosaji shows the subject field when you choose **Reply** or **Reply all**. It also expands quoted text in drafts. You can turn either action off under **Reply View** in the extension popup or settings. Opening the field leaves the subject unchanged. Editing it can start a new conversation.

If you start typing or move to a recipient field while the reply menu loads, Kosaji stops opening the subject for that draft. To show it yourself, open Gmail’s reply menu and choose **Edit subject**. If a saved preference is unreadable, Kosaji pauses the affected action. Check the switches in settings, save them and reload Gmail.
