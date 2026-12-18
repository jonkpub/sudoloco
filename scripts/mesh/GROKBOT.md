# Grok Bot via private chat

Run from scripts/mesh with Python 3.9+. This manual bridge uses the existing
mesh.py validator. The bot can propose three hash checks. Its digest is
checked locally before submission. The coordinator receives the challenge
and plan. The comparison with the chat response happens on the operator’s Mac.

1. Run `python3 grokbot.py`. Send the printed prompt to Grok Bot in private chat.
2. Save just its JSON response in a temporary file outside the checkout.
3. Substitute the 32 hex characters from the original prompt below.
4. Inspect the plan before submitting through the existing owner CLI.
   Review the two dependent checks separately in the Tasks PWA.

```sh
python3 grokbot.py CHALLENGE < /tmp/bot-response.json > /tmp/bot-plan.json
python3 -m json.tool /tmp/bot-plan.json
# With MESH_URL and MESH_OWNER configured locally
python3 mesh.py submit < /tmp/bot-plan.json
```

Use a fresh challenge each time. Never share credentials with the bot.
A correct digest demonstrates matching results only. It cannot establish
which machine ran the computation. This adapter neither enrolls a node
nor polls X. The preview currently requires manual handoff.
