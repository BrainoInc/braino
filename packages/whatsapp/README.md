# braino-whatsapp

Brings the WhatsApp groups you choose into a Braino collection. It runs on your
own computer: your WhatsApp session never reaches Braino's servers, and only
messages from the groups you tick are sent.

## Before you use it

- **WhatsApp does not allow this.** The daemon connects the way WhatsApp Web
  does, as a linked device, using the unofficial [Baileys](https://baileys.wiki)
  library. WhatsApp's terms prohibit unofficial clients, and WhatsApp may ban an
  account that uses one. That is true for any number.
- **Your own number or a spare one.** With your own number the daemon receives
  every chat you are in and drops all but the ticked groups on your computer.
  If you would rather it could not see your other chats at all, register a
  spare number in WhatsApp, add it only to the groups you want in Braino, and
  link that one.
- **A phone is still needed.** The number must be registered in WhatsApp on a
  phone, and WhatsApp removes linked devices if that phone stays offline for
  about two weeks.
- **It syncs only while it runs.** Messages sent while your computer is off
  arrive when it is back, as far as WhatsApp still holds them for the device.
- **The other members are not asked.** You are responsible for whether a
  group's conversation may be copied into Braino.

## Set it up

Needs Node 20 or later.

1. In Braino, add a collection from the **Documents** template for the
   messages. Then open **Integrations** and create an incoming webhook for that
   collection. Copy its address; Braino shows it once.
2. Link the WhatsApp account. It prints a QR code to scan from the phone
   (WhatsApp > Settings > Linked devices > Link a device):

   ```bash
   npx braino-whatsapp link
   ```

3. Save the webhook address when asked:

   ```bash
   npx braino-whatsapp webhook
   ```

4. See the account's groups, and tick the ones to sync:

   ```bash
   npx braino-whatsapp groups
   ```

   ```bash
   npx braino-whatsapp sync "Product team"
   ```

5. Leave the daemon running:

   ```bash
   npx braino-whatsapp run
   ```

Each new message in a ticked group becomes one Reference in the collection,
titled with the group, the sender's WhatsApp name and the time.

`braino-whatsapp unsync "<group>"` stops syncing a group.
`braino-whatsapp unlink` removes the linked device and deletes the session keys
from this computer. To cut the daemon off from Braino, revoke the webhook under
Integrations.

## What it keeps and sends

Everything is in `~/.braino/whatsapp`, readable only by you
(`BRAINO_WHATSAPP_HOME` moves it):

- `session/`: the WhatsApp session keys. They never leave this computer.
- `config.json`: the webhook address and the ticked groups.
- `outbox.json`: messages from ticked groups that have not reached Braino yet.
  They are retried until Braino accepts them.

A message from a chat that is not ticked, and every one-to-one chat, is dropped
before anything is written or sent. Members' phone numbers are not sent, only
the name each shows in WhatsApp.

## Not yet

- Messages from before the account was linked.
- Edits and deletions: a message edited or deleted in WhatsApp stays in Braino
  as first sent.
- Photos, voice notes and files. A photo's or file's caption is synced.
