# Course materials — apps that answer from a faculty member's readings — design

**DRAFT, 2026-12-21, awaiting Rich's approval; his answers so far are at the end.** Nothing is built. Request 5 of
[`2026-12-21-app-benchmark-design.md`](2026-12-21-app-benchmark-design.md) is its test.

## Why

Faculty will ask for apps that answer from their own readings. That needs a vector database (we use Qdrant), parsing, chunking and
embedding. Later UBC will have a **document parsing service** (its API exists: `~/Developer/ubc-document-parsing-api`) and a **RAG service**.
We need something that works now and can move to both without rewriting every app.

**Success:** a faculty member describes such an app and gets a working one; and when a service arrives, an app moves by taking a new
version of one component. **Not now:** either service itself, sharing materials between apps, Canvas.

## What is true today (measured 2026-12-21)

**Manifest lists Qdrant and cannot run it.** `runtime/docker/services.ts` creates every service as if it were Mongo:
- its data volume is mounted at `/data/db`, and Qdrant writes to `/qdrant/storage` — **so the index is lost when the container is replaced**;
- it is given Mongo's password variables, so **Qdrant starts with no key** while the app is told it has one;
- its health check runs `curl`, which **is not in the image**, so a deploy would wait 90 s and fail.

`node-ts-mongo@1` also offers only Mongo (FE-21), and Qdrant's image is in no seed list.

**An app holding students' names may not use embeddings.** `default-embed` is approved to `medium`; names make an app `high`.

**The packages are large.** Adding `ubc-genai-toolkit-rag` and `-document-parsing` takes an app from 76 MB of packages to 233 MB (on macOS), so
they must not go in every app.

**The edge refuses a request over 10 MB.**

## The two models (measured 2026-12-21, on Manifest's key)

Both answer at UBC's gateway, are served from `pickerel.arc.ubc.ca`, and work through Manifest's own LiteLLM too.

**`ubc-embedding-small`** is `qwen3-embedding-0.6b`: **1024 numbers a passage** (`default-embed` gives 768), 5,000 tokens in one input accepted, 64 passages in 0.8 s. A
question scored 0.79 against the passage that answers it and 0.30 against one that does not.

**`ubc-docs-medium`** is `granite-docling-v2-2b`: one page **image** in, the page's structure out, in under a second. On a made-up page it returned every heading,
the table cell by cell and the formula, and the same from a poor scan. **Three things it needs, each a silent failure without it:**
- **the prompt is exactly `<doclang>`.** Asked in ordinary words, it returned the table and dropped the rest of the page, with a normal `200`;
- **`skip_special_tokens: false`.** Without it the table's cells run together: `12.4 | 11` came back as `12.411`;
- **a PDF must be turned into page images first** (its card says 144 DPI). The toolkit's parsing package already carries what that takes.

One image per page means **the page number for a citation is always known**. Word and text files have no pages to render; the toolkit's package reads those.

**What Manifest needs for them:** `MANIFEST_GATEWAY_MODELS` registers every entry as a chat model, so an embedding model cannot be added that way
today, and a document model would be offered to apps as one to chat with. Each entry needs to say its kind: chat, embedding or document. They also need
the network: with it off, preparing a material waits and is retried rather than failing.

## The idea: apps talk about materials, never about Qdrant

An app gets one component, `materials`, with five functions. **No other code in the app names Qdrant, a collection, a vector or a chunk.**

```js
addMaterial({ title, file })      // answers at once: { id, status: 'preparing' }
listMaterials()                   // each with status: preparing | ready | failed, and why
replaceMaterial(id, { file })
removeMaterial(id)
search(question, { limit })       // passages: { text, materialId, title, page, heading, score }
```

| | Now | With the parsing service | With the RAG service |
|---|---|---|---|
| Parse | `ubc-docs-medium`, a page at a time; the toolkit for Word and text | the service | the service |
| Chunk | the toolkit's package, in the app | the service | the service |
| Embed | `ubc-embedding-small`, through Manifest | the same | the service |
| Store and search | the app's own Qdrant | the same | the service |
| **The app's code** | **the five functions** | **unchanged** | **unchanged** |

## What keeps us out of a corner

1. **Adding a material is never instant.** The parsing service is *send, then poll*. If today's version answered only when finished, every
   app's page would be built on that and break later. So `preparing` exists from day one.
2. **The original file and its extracted text live in the app's Mongo. The index can always be thrown away and rebuilt from them.** This is what
   makes changing the embedding model, or moving to a service, possible at all. It also means only Mongo needs backing up.
3. **The index records what made it**: embedding model, vector size, chunking version. If any differs at startup, it is rebuilt rather than
   searched. Vectors from two models cannot be mixed, and the failure looks like poor answers rather than an error.
4. **Materials have our ids, not Qdrant's**, and a passage always carries its title and page, because citations depend on them. The parsing
   service already returns page numbers and headings with each chunk; until then we parse a page at a time, so we know both.
5. **The logic lives in a package, not in each app.** Apps keep their own copy of blueprint code for ever, so anything there needs changing app by app.
   A small wrapper goes in the app; the work goes in a version of `ubc-genai-toolkit-rag`, whose `provider` setting has only `qdrant` today and
   is where the service goes.

**The honest limit:** moving still means a new version of each app, built and deployed. This makes that a version change, not a rewrite.

Preparing runs in the background, claimed in Mongo, because production runs two or three copies of an app and only one should do it.

## Approaches

| | Trade-off |
|---|---|
| **A. A `course-materials` starter on today's blueprint, with the component** (recommended first) | Ships soonest; only apps that need it carry the packages. An app made without it cannot gain it until FE-32 lets an agent add a dependency |
| B. A second blueprint for retrieval apps | Clean, but doubles what we patch each time an advisory lands (three times in ten weeks) |
| C. The approved toolkit catalogue first (bring-your-own-agent plan, Task 6a) | The right home in the end. Waits behind FE-32 and several sittings |
| D. Build a small RAG service now | No migration later. It is the service we do not have yet, with multi-tenancy and access control to get right first |

**A, written so its files become C's first new toolkit**: the component, its guide (`agents/materials.md`, telling the agent when and how to use
it, how to cite and when to refuse) and its pins move together.

## The work, in order

1. **Make Qdrant a real service**: its own volume path, key and health check, from the catalogue rather than Mongo's; its image seeded and checked; telemetry
   off. Proved by data surviving a redeploy, and by a request without the key being refused.
2. **The two models registered**, each with its kind and level; **the blueprint offers Qdrant**, additively.
3. **The package and the component**, then the starter: upload, list with status, ask, cited answer, *not in the readings*.
4. **The guide**, and request 5 of the benchmark, with its broken copies.

**First version's limits:** PDF (scanned too), Word and text up to 10 MB; only staff add materials; **no malware scan until the parsing service**, which does
one, so files stay staff-only.

## Decided by Rich, 2026-12-21

1. **Apps at `high` may use the embedding model** — *"yes"*, asked of the laptop's local one. He then named the model: **`ubc-embedding-small`**, *"that's the right
   embedding model"*.
2. **The logic lives in `ubc-genai-toolkit-rag`** — *"yes"*. It needs a release of that library, in its own repository.
3. **The RAG service will be per app** — so `search` takes no course.
4. **`ubc-docs-medium` parses documents**, so an app can read PDFs before the parsing service exists.

**Open, one question:** which level are `ubc-embedding-small` and `ubc-docs-medium` approved to? His first answer was about a model on this laptop. These two run on
`pickerel`, UBC's own hardware, as `ubc-qwen-27b` does, which he approved to `very-high`. *Recommended:* the same for both.
