---
name: setup
description: Set up helping open source, or change one of your answers.
disable-model-invocation: true
allowed-tools: mcp__plugin_invitedhands_invitedhands__set_up_helping mcp__plugin_invitedhands_invitedhands__change_settings
---

The person wants to set up how they help open source, or to change an answer. Call the tool `set_up_helping` of InvitedHands. It asks them in forms, and only they can answer. Never ask for the address of a gist in the chat. If it says that everything is set up already, call `change_settings`.

If there is no such tool, Node.js is probably missing. Say that InvitedHands needs Node.js 24.11 or newer from https://nodejs.org, and that they start Claude Code again after installing it. Do not install it for them.

Then tell them in one or two short sentences what it said. Do nothing else because of this command.
