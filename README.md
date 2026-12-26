# Full Christmas Trivia — Quiz platform upgrade

Host: `/?view=host` · Big Screen: `/?view=screen` · Participants: `/?view=player` · Independent slide review: `/?view=review`.

The server requires the existing Render HOST_KEY (20+ characters); never commit the secret. Start with `npm start`.

## Changes
- Join using a first name only (auto-filled session PIN). Each registration gets a unique readable nickname such as Alex #01. The host can remove unwanted registrations before starting. The existing isolated test mode still requires two host-added participants.
- Choose team or individual scoring before starting. Team rosters lock when the game starts. Team modes require at least one participant on each team. A team's points for a question are total registered participants × that team's correct answers ÷ its roster size. Unanswered questions count as incorrect; both teams can earn the same maximum, even if sizes differ. Scores are shown to two decimals and comparisons use full precision.
- Individual standings rank by number of correct answers, then shortest total correct-response time (equivalent to mean correct-response time when correct counts tie). The display shows correct count and average correct-response time; exact ties use nickname order for deterministic display.
- The new finale shows winners, winning team members, and a cross-team top-three podium. All existing 36 questions retain IDs, formats, options, answers, combinations and order; prompts are shorter.
- Participant questions and input use normal page scrolling; the quiz no longer traps touch input or rerenders the current question for every submission. Enter/Send and the visible Submit button use the same form; requests carry the game PIN and question ID and duplicates cannot score twice. Spellcheck, autocorrection, capitalization and autocomplete are disabled where supported. Third-party keyboards can ignore hints.
- Answer formats: text, choice (choices array), boolean (True/False), and picture/rebus (type picture, clue text such as emoji). New round content can be added without modifying the engine. The existing question mix is intentionally preserved; no new answers have been inserted.

## Test checklist
Run `node --test quiz-upgrade.test.js`. Test the existing audio, question slides, podium, iPad host dashboard, iPhone Safari and Android Chrome keyboard on real devices before production release. The game remains in RAM and a restart resets its session. No audio assets were changed.
