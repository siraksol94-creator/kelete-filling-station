# Paul — how to work on this repo

Hi Paul. Read this before every session. It is short on purpose.

Owner: Sirak (`siraksol94-creator`)
You: `paulmarwizi`
Your branch: `dev1` (never work on `main`)
Repo: https://github.com/siraksol94-creator/kelete-filling-station
Production: https://keletezm.com

---

## The rules (don't break these)

1. **Never work on `main`.** Only Sirak merges to main.
2. **Never `git push -f` (force push).** Ever.
3. **Never `git init` inside the repo folder.** If broken, delete the folder and re-clone.
4. **Never run `git add .`** — it is how `.env` files, `.gradle` cache, and accidental edits get committed. **Always add files by name** (`git add backend/routes/foo.js`).
5. **Always `git status` before `git commit`.** Read the list. If anything looks wrong (an `.env`, a `.gradle/` file, a change you didn't mean to make) — DO NOT commit. Discard first.
6. **Real commit messages.** Not "feat: short description". Say what the change actually does.
7. **If a test fails, fix the wiring — don't delete the feature.** Features on `dev1` are usually finished; failures after a merge mean a merge dropped a line of wiring. (The Dec 10 incident: 18 "failing" tests looked like unfinished features but were actually finished features with dropped wiring. See `CHANGELOG-SIRAK-NOTES.md` or ask Sirak.)

---

## Every time you want to PULL the latest code

```powershell
cd C:\Users\User\StudioProjects\SidanProjects\empty\kelete-dev1
git status
```

- If `git status` shows changes → stash or commit them first (never lose work).
- Then:

```powershell
git checkout dev1
git fetch origin
git merge origin/main
```

That's it. You now have Sirak's latest + your own in-progress work on `dev1`.

---

## Every time you want to PUSH your changes

```powershell
cd C:\Users\User\StudioProjects\SidanProjects\empty\kelete-dev1
git status
```

- Read the list. Anything suspicious (`.env.development.local`, `.gradle/*`, files you didn't touch)? **STOP.** Fix `.gitignore` or `git checkout -- <file>` to discard, then re-check.
- When the list is only files you meant to change:

```powershell
git add backend/routes/thatOneFile.js frontend/src/pages/ThatOnePage.js
git status
git commit -m "fix: what this change actually does"
git push origin dev1
```

- Then open a PR on GitHub: **dev1 → main**. Sirak reviews and merges.
- **Do not merge your own PR.** Only Sirak merges to main.

---

## If you use Claude on the web (not in VS Code)

- Claude web can't see your files directly. **Paste what it asks for** (file contents, terminal output).
- If Claude gives you a `.mbox` patch file: save it to `C:\Users\User\Downloads\`, then run:

  ```powershell
  cd C:\Users\User\StudioProjects\SidanProjects\empty\kelete-dev1
  git status                    # must be clean first
  git am --keep-cr "$env:USERPROFILE\Downloads\<patch-file-name>.mbox"
  ```

- If `git am` fails with "does not match index": run `git checkout -- <file>` on the file it complains about, then try again.
- If `git am` goes wrong at any point: `git am --abort` and start over.

---

## Before you run tests on your PC

CI uses **Node 20**. If your PC has a different version, some tests may fail locally that pass on CI (and vice-versa). To match CI:

```powershell
cd backend
npm ci              # clean install, matches CI exactly
npm test
```

The backup tests (`10-backups.test.js`) **fail on Windows without WSL** — that is a local-environment issue, not a code bug. Ignore those two.

---

## When something breaks after merging `main` into `dev1`

1. Don't panic. Don't delete features.
2. Run `npm test` in the backend folder — read the errors.
3. Usually the merge dropped one line that calls a function. Open the test, open the route/service it tests, add the missing line back.
4. If you're stuck → push what you have to `dev1`, open a PR, and tag Sirak in the description. Don't guess-delete half the file.

---

## Lessons from Dec 10 2026

- Sirak had committed `.env.development.local`, 7 `.gradle` cache files, and an accidental `api.js` change — all slipped in with `git add .`. Cost half a day to unwind.
- 18 backend tests went red for an entire day. Every PR after that showed red, so new real bugs became invisible. **Red CI is not acceptable** — fix it the same day or roll back.
- The business decision (shop till lock vs keep selling) was not in the code, only in Sirak's head. **If a merge needs a decision only Sirak can make, ask before patching.**
- Two Claudes working together (Sirak's in VS Code, yours on the web) landed one clean patch via `git am`. Workflow works — but only because nobody force-pushed and nobody touched `main` directly.

---

**Short version:** pull main daily, work on `dev1`, `git status` religiously, PR to main, let Sirak merge.
