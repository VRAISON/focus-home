# A 60-second demonstration

A script for showing FOCUS Home in one minute, for a recording or a live demonstration. Every
service in it is made up and runs on the presenter's own computer. Nothing from a real
installation appears.

**Not rehearsed as written.** Each step uses something that exists and is covered by the browser
tests (`e2e/tests/health.spec.ts`, `e2e/tests/assistant-proposals.spec.ts`), but this script was
not run from start to finish against the clock, and the answer of an AI assistant differs from
run to run. Rehearse it once and adjust the timings.
<!-- verify wording after wave 3: button and heading names in the shot list were read from the source while the health interface was still being built -->

## The story

A household dashboard is working. One service hiccups and recovers by itself; FOCUS Home shows a
warning, not an alarm. Another service really goes down. The owner asks an assistant what
changed, the assistant drafts a "troubleshooting" layout, the owner approves it, looks at it,
and undoes it. The Home layout is never changed.

## Before you record (about ten minutes, off camera)

You need Node.js 24, the source, and an assistant that speaks MCP (the example uses Claude Code).
Use three terminals.

**1. Pretend services.** They listen on this computer only.

```sh
npx tsx e2e/fixtures/service-server.ts 18239
```

**2. FOCUS Home on a throwaway data folder.**

```sh
npm ci && npm run build
FOCUS_DATA_DIR=/tmp/focus-demo PORT=18240 \
  FOCUS_INSECURE_LOCAL=1 FOCUS_ALLOW_LOOPBACK=1 \
  FOCUS_OBSERVER_NAME="FOCUS on the home server" \
  npm start
```

`FOCUS_ALLOW_LOOPBACK=1` lets checks reach services on the same computer. It is for
demonstrations and development only.

**3. Claim it and fill it.**

```sh
FOCUS_DATA_DIR=/tmp/focus-demo node dist/server/cli.js setup-token
```

Open `http://localhost:18240`, type the code, choose a password, and choose **Import**. Paste
this list (the CSV format; every name is fictional):

```csv
name,url,description,category,tags
Film Library,http://127.0.0.1:18239/s/films/,Films and series,Media,video
Music Room,http://127.0.0.1:18239/s/music/,Streaming,Media,audio
Photo Album,http://127.0.0.1:18239/s/photos/,Photos and albums,Media,pictures
Storage Box,http://127.0.0.1:18239/s/storage/,Pools and shares,Network,nas
Name Server,http://127.0.0.1:18239/s/dns/,Local names,Network,dns
Recipe Box,http://127.0.0.1:18239/s/recipes/,Family recipes,Household,
```

**4. Switch the checks on.** Edit each application, switch its health check on and set the
interval to 15 seconds. Then open **Settings > Monitoring** and approve the one destination
(`http://127.0.0.1:18239`). Wait until all six read **Up**. Open the **Health** drawer and press
**Mark as seen**, so that the recording starts with nothing new.

**5. Connect the assistant.** Under **Settings > Assistant access**, switch it on and create a
credential for the Home layout with the permissions `status`, `catalog`, `history` and `propose`.
Store it with `focus-mcp login` and register `focus-mcp` with your assistant, as described in
[MCP.md](MCP.md). Use `FOCUS_URL=http://localhost:18240`. Ask it one question to make sure it
answers.

**6. Two commands ready to paste** in the third terminal:

```sh
# A: the film library stops answering
curl -s -X POST -H 'content-type: application/json' -d '{"mode":"down"}' http://127.0.0.1:18239/__control/films
# B: it answers again
curl -s -X POST -H 'content-type: application/json' -d '{"mode":"up"}' http://127.0.0.1:18239/__control/films
# C: the storage box stops answering, and stays down
curl -s -X POST -H 'content-type: application/json' -d '{"mode":"down"}' http://127.0.0.1:18239/__control/storage
```

Hide the browser's address bar or zoom so that `localhost:18240` is not the first thing people
read. Set the window to about 1440 by 900.

## Shot list

| Time | On screen | Action | Say (or caption) |
| --- | --- | --- | --- |
| 0:00–0:06 | The dashboard: six tiles in three groups, all **Up**. | Move the pointer across the tiles. Open and close search. | "This is FOCUS Home: every service at home, one page. It runs on your own machine." |
| 0:06–0:14 | The **Film Library** tile changes to **Warning**. | Off screen: command A. On screen: open the tile's health panel and press **Check now** once. Read the sentence: "Warning … the last check failed … It counts as down only if the next check fails too." | "One failed check is a warning, not an alarm." |
| 0:14–0:20 | The tile returns to **Up**. | Off screen: command B. Press **Check now**. | "It came back by itself. No outage is recorded." |
| 0:20–0:30 | **Storage Box** goes to **Warning**, then **Down**. The header shows one service affected. | Off screen: command C. Open Storage Box and press **Check now** twice. | "Two failures in a row: now it is down, with a plain reason and the time it started." |
| 0:30–0:36 | The **Health** drawer: "Needs attention now" lists Storage Box; "Since your last visit" lists what happened. | Click the status indicator in the header. Do not press **Mark as seen**. | "It remembers what changed since you last looked, on every device you sign in on." |
| 0:36–0:46 | The assistant's window. | Type: *"What changed in the last ten minutes? Make me a troubleshooting view with what is still down, and leave Home alone."* Let it answer: Film Library had a brief failure and recovered; Storage Box is down. It returns a review link. | "An assistant can read this through focus-mcp. It is read-only: it can draft, it cannot change anything." |
| 0:46–0:54 | The draft's review page: before and after, who made it, what it touches. | Open the link. Point at "What would change". Leave **Create as a new layout** selected and press **Create the new layout**. Open the new layout. | "I decide. Approving makes a private copy." |
| 0:54–1:00 | The new layout, then the review page with the undo control, then Home. | Go back, press **Undo**. Switch to Home: it is exactly as before, Storage Box still **Down**. | "One step to undo. Home was never touched." |

## If something goes differently

- **The tile does not change when you press Check now.** The check was not approved, or the
  application's health check is off. Fix it before recording.
- **The assistant makes no draft.** It does that, correctly, when nothing is still down. Make
  sure command C ran and Storage Box reads **Down** before you ask.
- **The assistant words its answer differently.** That is expected. Record until you get a take
  that is short enough, or cut to the review link.
- **You pressed Mark as seen by mistake.** Nothing is lost; the drawer just shows nothing new.
  Run command A and B again for a fresh change.

## Afterwards

Stop the three programs with `Ctrl C`, revoke the credential if you will keep the data folder,
and delete `/tmp/focus-demo`. Run `focus-mcp logout` to remove the stored credential.

## Rules for any public recording

- Only made-up services, names and addresses. No real host names, no real addresses, no real
  people.
- Never show a setup code, a password or an assistant credential, even a throwaway one.
- Say that the services are pretend ones. Do not present the demonstration as a real outage.
- Do not show brand logos that the build does not include by default.
