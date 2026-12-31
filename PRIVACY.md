# Privacy

Kosaji has no central account, analytics service or automatic error reporting. The four extensions have separate storage and permissions. Chrome can sync preferences across devices when browser sync is enabled. Unpacked extensions and local helpers must be updated separately.

| Product | Data boundary |
| --- | --- |
| [Mail](extensions/gmail/PRIVACY.md) | Gmail page state and saved settings. Optional tools can send selected text to an external CLI or provider and use Gmail, GitHub, Zoom or Calendar APIs. Review background registration and grants before enabling them. |
| [Repo](extensions/github/PRIVACY.md) | GitHub page state and preferences. Optional download matching and native messaging need additional permissions. A CLI provider may receive comment context. |
| [Calendar](extensions/calendar/PRIVACY.md) | Read-only event access, local scheduling and optional meeting navigation. Meeting providers receive normal browser requests when a link opens. |
| [Cite](extensions/docs/PRIVACY.md) | Selected Google documents, Google Picker, Zotero Desktop and a local companion. Optional AI reviews can share approved manuscript text and evidence with a selected client or provider. External literature searches send keywords to the chosen catalog. The Picker page can read the short-lived token in the URL fragment. Host it yourself and trust every script it loads. |

Inspect external tools’ own privacy settings and logs. To stop access, disable the feature, revoke its grants, and remove any separately installed native helper or background service. Review saved preferences before clearing extension storage. Keep diagnostic reports local until you have removed personal and confidential details.
