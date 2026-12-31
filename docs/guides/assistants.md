# Which AI assistants work with this

Your assistant can bring up a project that would welcome help, and stop everything. To start a job or to allow more, it needs your own answer, in a small form that the AI cannot fill in. So the question for each program is: can it show such a form?

The connection is an open standard, the [Model Context Protocol](https://modelcontextprotocol.io) (MCP), and the form is called *elicitation* there. `invitedhands mcp --setup` prints what to paste into the settings of your assistant and changes nothing itself.

| Assistant | Can it show the form? | Did anybody try it? |
| --- | --- | --- |
| **Claude Code** | Yes, [says its documentation](https://code.claude.com/docs/en/mcp#respond-to-mcp-elicitation-requests) | Version 2.1.358 on Linux shows our forms and the [fixed commands](supporters.md#talk-to-your-assistant), tried without a login and with a made-up AI. Nobody has had a real conversation with it yet |
| VS Code with Copilot | Yes, [says its documentation](https://code.visualstudio.com/api/extension-guides/ai/mcp). In Autopilot it answers no for you | No |
| OpenCode | Yes, [says its documentation](https://opencode.ai/docs/mcp-servers) | No |
| Cursor, Grok Build | Yes, [says their common documentation](https://docs.grok.com/build/agents-window/mcp), without a version | No |
| Codex | Probably. A [setting](https://learn.chatgpt.com/docs/config-file/config-reference.md) speaks of it, the list of features does not | No |
| Zed | No, [says its documentation](https://zed.dev/docs/ai/mcp) | No |
| Others | We do not know | No |

*What the documentation says was read on 2026-12-28.*

If yours cannot show the form, it can still tell you how your volunteer work is going, and stop it. For the rest you use [the commands](supporters.md#in-the-terminal).

## Which one does the work

You choose this during setup. Today that is Claude Code, because it is the only one of which we know how to take away every tool. Codex and OpenCode cannot do the work yet, and `invitedhands assistants` says why. [Ask for the one you use](../../SUPPORT.md).

If you use one of the others, please [try it with practice projects](../../README.md#see-it-work) and tell us what you saw.
