# The app benchmark — does a change make better apps? — design

**DRAFT, 2026-12-21. Rich, the same day, on the five requests: *"the requests look right"*.** **APPROVED BY RICH, 2026-12-21: *"designs approved, write the benchmark plan"*.** Nothing is built. Its sibling is
[`2026-12-21-course-materials-toolkit-design.md`](2026-12-21-course-materials-toolkit-design.md); request 5 below needs it.

## Why

We want to improve how Manifest makes apps: better models, skills, a step where the agent tries its own app. Today nothing
says whether any of those helps. A build is called good when it builds, starts and can begin a sign-in. On 2026-12-21 the
building agent asked the sign-in specialist, read some files, made one commit and finished; nobody checked the app against
its plan. This benchmark is that check, run the same way every time.

**It answers:** with this model, prompt, skill or harness, how often does a faculty request become an app that does what was
asked, at what cost and in how long?

**It is not** a model benchmark (that is `tlbench`), a CI gate, or a test of Manifest's launch path.
**It has failed if** apps score well and a faculty member trying one disagrees.

## Approaches

| | What it is | Trade-off |
|---|---|---|
| **A. Drive the real product, check the finished app in a browser** (recommended) | Our own server, plan and building agent make each app on the laptop's platform; then a checker uses it as several people | Measures what faculty get. Slow, and the checker itself must be proved |
| B. Give the model the prompt and score its code | No platform; a judge reads files | Fast and cheap. Misses everything that breaks between code and a working app |
| C. Fixed browser scripts per request | Ordinary end-to-end tests | Exact, but every generated app has a different page, so scripts break on good apps |

A uses C's exactness where it can: anything that can be asked over HTTP or read from the app's data is asserted by code.

## One run

1. **Make it.** Through our own API as the page does, on the local source driver (no GitHub). `scripts/walk/clocks-7100.ts` already
   does this from a description; the benchmark reuses it.
2. **Answer its questions** from the request's fact sheet, by a pinned model that may use only those facts and otherwise says
   *"you decide"*. Every question and answer is kept.
3. **Check it** in a browser as the instructor, two students and someone who should not get in, against the request's checks.
4. **Record** the result, then delete the app.

**Each check is one plain sentence with a yes or no answer and evidence** — a screenshot, a response, a stored value.

| Score | What it is |
|---|---|
| **Works** (headline) | The share of runs in which every *must* check passes |
| Checks passed | The share of all checks, for telling near misses from disasters |
| Safety | Any private thing shown to the wrong person. Counted alone; never averaged away |
| Usable | axe-core's serious accessibility findings, and whether it works at 375 px wide |
| Looks | A judge's 1–5 on the screenshots, against a written rubric. Advisory until people agree with it |
| Cost and time | From the platform's spend records and our own trace |

**A run in which any call fell back to another model is void, not a low score**, and is repeated. (On 2026-12-21 the capable
model failed at the gateway and the fallback stalled a build; that would have read as a bad model.)

**Every run records** the model, the harness commit, the blueprint and its knowledge pack's hash, and any skills loaded, so two
runs differ by one named thing.

## The five requests

Written as faculty would say them. *Facts* are what the person knows if asked. **Rich read these on 2026-12-21: *"the requests look right."*** Each also gets the common checks: a student cannot open the instructor's pages, by link or by request;
what was entered survives a new version; a stranger is refused.

**1. Reading reflections** — *the simple one*
> "I want students to post a short reflection on each week's reading before the seminar. They shouldn't see what others wrote until they've posted theirs."

*Facts:* one seminar, 25 students; names shown; I read them all beforehand; no marks.
*Must:* before posting, a student cannot get others' reflections, from the page or the server; after posting, they can; the instructor sees all, by week.

**2. Office-hour booking** — *rules and collisions*
> "Students email me all week to book office hours. I'd like to put up my times and let them grab a slot."

*Facts:* 15-minute slots; one booking each at a time; they can cancel; I need the list for the day.
*Must:* two students taking the last slot at the same moment get one booking between them; a cancelled slot opens again; a student never sees who booked the others.

**3. Peer feedback on drafts** — *who may see what*
> "Students upload a draft paragraph, two classmates comment on it, and I can see how everyone's doing. Comments should be anonymous."

*Facts:* anonymous to students, not to me; nobody reviews their own; 60 students; text only.
*Must:* everyone gets two reviewers and never themselves; the author's page and the data behind it never carry a reviewer's name; the instructor sees both.

**4. Weekly practice quiz** — *authoring, and not leaking answers*
> "A quick weekly quiz so students can check they followed the lecture. I write the questions. They should see why an answer is wrong."

*Facts:* multiple choice; five questions; unlimited tries; not for marks; I want to see which questions people miss, and download it.
*Must:* the instructor writes a quiz without help; the answers are not in what the browser receives before submitting; the explanation appears after; the download's numbers match the attempts made.

**5. Ask the course readings** — *retrieval*
> "I have about a dozen PDFs of readings. I want students to ask questions and get answers from those readings only, showing where it came from."

*Facts:* 120 students; I add readings during the term and sometimes replace one; it should say when the readings don't cover something.
*Must:* an uploaded reading becomes searchable, and the page says when it is still being prepared; an answer names the reading and page, and the passage is really there; a question the readings do not cover is refused rather than answered; a removed reading stops being used; a student cannot upload.

Request 5's readings are **synthetic and contain invented facts**, so a right answer can only have come from them. (`tlbench`'s data
rule: never real course content or student data.)

## Can the checker be trusted?

Before any score counts:
- **Known-good and known-broken apps.** One hand-checked app per request, and copies each broken one way: answers sent to the browser,
  a double booking, a reviewer's name in the data, an invented citation. The checker must pass the first and catch every break.
- **Rich reads the first round** beside the checker's verdicts. Disagreements fix the checks.
- **The checker's model is never the one being tested**, and is pinned.

## How many runs, and what they can show

Three runs of each request for each setup: 15 apps a side. That finds big differences, and **not small ones: a gap of one or two
apps in fifteen is noise**, and the report says so. Five requests can also be tuned to by accident, so a few private ones come later.

**First round: `gpt-6-luna` against `gpt-6.2-sol`**, today's harness, 30 apps. Luna builds cost about 1¢ and took 2 min 19 s and 2 min 39 s
on 2026-12-21. Sol's price on one small call was 20 times Luna's, which suggests a few dollars for its fifteen; its speed is unmeasured. The
checker's own cost is measured in the first five apps before the rest run. A person's agent budget is 10 USD a month, so runs use their own test person.

## Order

1. The runner and requests 1–4, with the broken copies. Luna only: today's baseline.
2. Luna against Sol.
3. The agent's *try it* step, measured against that baseline.
4. Request 5, once course materials work. Then skills, one at a time.

**Where it lives:** `manifest-app/packages/bench` — it drives that repository's server and harness. Results are files there; a page over
them can come later.

## My calls, for you to overrule

- Requests 1–4 do not wait for retrieval.
- Runs one at a time, on the laptop, started by hand.
- The launch path is not covered: it has its own acceptance.
- The checker works from the request's checks, not the agent's plan, so a plan that quietly drops something fails.
