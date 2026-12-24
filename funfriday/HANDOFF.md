# Fun Friday — dropoff handoff

Staff flyer: **https://coachkenny.org/funfriday**  
Source file: `funfriday/index.html` in `kennyhin/coach-kenny` (GitHub Pages → coachkenny.org).  
Do **not** put this on athleticloop.com. That site is sports only.

---

## What it is

Friday playground reward for students who earned a **homerun** that week (great job all week). Only those kids go out. The rest of the class stays and keeps working.

- **Window:** 1:05–2:20 PM
- **Out:** 10 minutes
- **Transition:** 5 minutes after each session so yards can clear
- **Two grades at once**, playing separately:
  - Younger grade → **Kinder playground** (red pad)
  - Older grade → **big playground** (purple pad)
- Grades do **not** have to be neighbors (K+1 is not required)

---

## Locked Friday lineup

| Session | Out | Kinder playground | Big playground | They leave |
|---|---|---|---|---|
| 1 | **1:25–1:35** | 2nd | 3rd | Science · Power Hour |
| | 1:35–1:40 | | | Walk back |
| 2 | **2:00–2:10** | K | 5th | Math 30 (homerun kids only) · Science / Power Hour |
| | 2:10–2:15 | | | Walk back |
| 3 | **2:15–2:25** | 1st | 4th | Math 45 (homerun kids only) · Science / Power Hour |

Session 3 ends **5 minutes past 2:20** so the yards can clear. If 2:20 is a hard stop: start walking Session 2 at **2:08** and run Session 3 **2:10–2:20**.

---

## Why these pairs

Built from the 26–27 ES daily schedule workbook (K–5 tabs). Protect **Math, Writing, and Specials** as much as possible. ELA/Math matter most.

**Clean pull times (no Math / Writing / Specials):**

- 2nd: 1:25–1:55 Science
- 3rd: 1:05–1:50 Power Hour
- 5th as a whole grade: 2:00–2:20 (two afternoon tracks; both are off Math/Writing/Specials only after 2:00)
- 4th as a whole grade: **2:10–2:20** only
- K: no clean slot — Math the entire window (12:55–2:20)
- 1st: no clean slot — Specials 1:00–1:50, then Math 45

So:
- **2nd + 3rd** is the only pair where both grades are clean.
- **4th and 5th** have to go late because each grade has two teacher tracks.
- **K and 1st** cannot avoid Math in this window. Because only homerun kids leave, they go last. Teacher keeps Math going with everyone else. **Do not pull 1st during Specials.**

4th/5th afternoon tracks (do not ignore when changing times):

- **4th Pair 1** (Swanson/Johnson, LaSpina, Sanchez): Math until 1:25, Math 45 until 2:10, Science 2:10–2:50
- **4th Pair 2** (Tumanuvao, Hernandez): Reading until 1:50, Power Hour 1:50–2:50
- **5th Pair 1** (Bobadilla, Galvan, Christensen): Reading until 1:20, Writing 1:20–1:50, Power Hour 1:50–2:50
- **5th Pair 2** (Law, Young): Math until 1:15, Math 45 until 2:00, Science 2:00–2:50

---

## Traffic (from Kenny’s campus map)

1. **ENTER** by Cafe Gym (pink)
2. Walk left, then up onto the yard
3. Kinder playground = red pad (center-right). Big playground = purple pad (top-left). Soccer field sits between them.
4. **EXIT** top right (pink). Do not reverse through ENTER.

---

## Rules to keep

- Homerun earners only — not the whole class
- Do not replace Writing, whole-class Specials, or a full Math block
- Two grades per session, split across the two yards
- 10 minutes out, 5 minutes to walk back

---

## How to edit

The page stays on GitHub Pages. Visitors see a read-only lineup. Kenny opens **Edit lineup** and enters the passcode. Saves go to a Google Apps Script web app, the same kind of backend as the Bible Transcript Saver. The page shows **Last updated** in Pacific time.

`FUNFRIDAY_WEB_APP_URL` in `funfriday/config.js` is the deployed web app. If that constant is empty, every visit shows the built-in times and a notice.

Deploy steps are at the top of `funfriday/apps-script/Code.gs`:

1. New project at https://script.google.com. Paste that file over Code.gs.
2. Script property `PASSCODE` = the edit code.
3. Deploy as a web app. Execute as **Me**. Who has access: **Anyone**.
4. Paste the `/exec` URL into `funfriday/config.js` and push. GitHub Pages updates coachkenny.org.

**Reset lineup** publishes the built-in sessions to that same web app.

Print from the browser (Cmd/Ctrl+P) — one letter page.

Schedule source if times break: *Copy of 26-27 ES Grade Level Daily Schedules.xlsx* (K–5 schedule tabs).

---

## Open / decide later

- Is **2:25** OK for Session 3, or force a hard 2:20 stop?
- Aide coverage: one adult on Kinder yard, one on the big yard, each session
- Confirm how many homerun kids typically walk (not a cap — whoever earned it that week)
