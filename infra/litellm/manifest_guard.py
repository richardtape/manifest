# THE CAPABLE MODEL'S FALLBACK GUARD (FE-34 — the launch path plan's Task 6, Branch G). Loaded by config.yaml's
# `litellm_settings.callbacks: manifest_guard.proxy_handler_instance`; mounted read-only beside it by compose.yaml.
#
# §7, as Spec action 6 amended it: the on-premise model answers `default-chat-large` "whenever its provider cannot
# be reached or fails — a refused connection, a timeout, a rate limit or a server error, the network off included —
# and never for a request the provider refused as malformed, which is answered as the provider's refusal so its
# caller can correct it." LiteLLM 1.98.0's `general` fallback answers EVERY provider error, a client's malformed
# request included (Task 1's [M5], F7) — so without this file a caller who sent a bad request is answered by a
# smaller model and never learns the request was wrong.
#
# MALFORMED MEANS THE PROVIDER ANSWERED 400, 413 OR 422 (the controller's ruling 1, from the spec's words). A 401,
# 403 or 404 is the PLATFORM's provider credential, permission or model name failing — "fails" — and falls back,
# as do 408, 429, every 5xx, a timeout and a refused connection. A client told 401 would doubt its own key.
#
# THE PROVIDER'S STATUS, NOT LITELLM'S CLASS NAME (measured at Task 6). LiteLLM names an OpenAI-shaped error
# `BadRequestError` whenever its body says `invalid_request_error` — WHATEVER the status: a stub answering 401, 403,
# 404, 408, 413 and 422 with that body was named `BadRequestError` every time, while the exception kept the
# provider's own `status_code`. So the status decides; the class only when an exception carries no status.
#
# EACH REQUEST IS JUDGED BY ITS OWN FAILURE, READ FROM ITS OWN LOGGING OBJECT (fix round 1). The proxy makes one
# logging object per request and hands it to every attempt, the fallback's included (router.py:~3005 passes
# `litellm_logging_obj` through); a PROVIDER's failed attempt's exception is stored on it
# (`model_call_details["exception"]`, litellm_logging.py:~2875) BEFORE its failure reaches the router, and nothing
# between that attempt and the fallback's pre-call hook replaces it (`update_environment_variables` updates the
# dict, and runs after the hook). A ROUTER-MADE rejection is not stored that way (the whole-branch review's O1,
# sitting 4): `There are no healthy deployments for this model` (router.py:~10901, a `BadRequestError`, status 400)
# is logged in the BACKGROUND — a thread and a task, router.py:~11221–11235 — so the fallback's hook may or may not
# see it: seen, it is a 400 and the fallback is refused; not seen, there is no exception and the fallback is allowed.
# Measured at the fix round, in a probe LiteLLM from the pinned image: the fallback's hook saw the SAME object as
# the primary's attempt, holding the primary's exception and status (400, 401, 403, 404, 408, 413, 429, 503), and
# two concurrent requests sharing one trace and session id saw two different objects.
#   The first shape keyed a shared store by trace or session id, and a CLIENT names both — `x-litellm-trace-id`,
#   `x-litellm-session-id`, any `x-<vendor>-session-id` (an agent's `x-claude-code-session-id`), W3C `traceparent`
#   and `baggage` — so one request was judged by another's failure: a 401 sent with `baggage` was refused, and a
#   `no-log` request inherited its session's earlier status (the review; the Docker test's red run). No client can
#   name a logging object, and there is no store to go stale.
#
# SEVERAL FALLBACKS, IN ORDER (2026-12-21; `MANIFEST_CAPABLE_MODEL_FALLBACK=ubc-qwen-27b,default-chat-onprem`). THE
# FIRST PROVIDER'S ANSWER DECIDES FOR ALL OF THEM: a request IT refused as malformed is answered by no fallback, and
# one it FAILED is offered to each in turn — whatever a fallback says, a 400 for a prompt longer than that model can
# read among them. LiteLLM 1.102.0 walks the list in one loop (router_utils/fallback_event_handlers.py's
# run_async_fallback), `fallback_depth` 1, 2, … on one logging object. What that object holds at the second step
# DIFFERS (measured, a probe LiteLLM from the pinned image): on a plain request still the FIRST PROVIDER's
# exception, on a STREAMED one the FIRST FALLBACK's — so judged as step 1 is, a streamed request would lose its last
# model to a fallback's 400. So the verdict is reached once, at step 1, and kept on the logging object, which no
# client can name. When step 1's hook never ran — LiteLLM could route the first fallback nowhere, its deployment gone
# or cooling down — the verdict comes from `log_failure_fallback_event`, which LiteLLM awaits between the steps with the first
# provider's own exception (measured, streamed and not).
#
# The hook runs on the fallback deployment's call with `fallback_depth >= 1` ([M5]) and never on a first call.
# When it cannot see a failure — no logging object, no exception on it, or a read that fails — it ALLOWS the
# fallback: a failure it cannot see is treated as a failure.
#
# ITS KNOWN LIMITS (the whole-branch review, sitting 4) — named, not handled, and none reachable today but the last:
#  - It refuses EVERY fallback of EVERY model after a 400, 413 or 422: the hook is not told which model's fallback
#    list, or which TYPE of list, sent it. Today the platform sets only `general` fallbacks (`ai/capable.ts` never
#    sets `context_window` or `content_policy` ones). A future `context_window_fallbacks` entry would be defeated by
#    this file — LiteLLM names a context-window overflow `ContextWindowExceededError`, a 400 — and so would a
#    `content_policy_fallbacks` one.
#  - A 400 is not always the caller's. A provider may answer its OWN failure — a billing one, say — with 400; and
#    `LiteLLMUnknownProvider`, a `BadRequestError`, is the PLATFORM's misconfiguration (a provider prefix LiteLLM
#    does not know), which `ai/capable.ts` refuses to register. Either would be refused its fallback as malformed.
#  - A FALLBACK'S 422 TO A STREAMED REQUEST ends the walk, answered 422 (2026-12-21): LiteLLM swallows it (F8, below)
#    and calls no deployment hook on a stream's answer, so nothing here can hand the request on. A plain one is.
#
# WHAT THE CLIENT SEES WHEN REFUSED: the provider's refusal. When a fallback raises, the router answers the ORIGINAL
# exception (router.py's async_function_with_fallbacks_common_utils) — the provider's status, LiteLLM's `type` for
# it, `code` the status, and the provider's message with LiteLLM's fallback debug text appended ([M5], F10). The
# message raised here lands in that debug text AND in LiteLLM's ERROR log line, so it is a fixed sentence: never
# the provider's message, which could quote the request.
#
# A PROVIDER'S 422 IS ANSWERED 422 — THE SECOND GUARD, BELOW (F8; the faculty-ready plan's Task 6, its Task 1's
# [M3] guard (E)). With `drop_params: true`, LiteLLM 1.98.0's OpenAI provider answers a 422 by dropping params and
# retrying once (llms/openai/openai.py, `for _ in range(2)`), and when the retry is refused too the loop ends
# without returning: `None`. No exception, so no fallback is asked and the hook above never runs. Unguarded, the
# proxy answered that `None` as HTTP 200 with the body `null`, and a STREAMED request as 500 with LiteLLM's own
# Python error ("'async for' requires an object with __aiter__ method, got NoneType"). So two proxy hooks refuse a
# `None` answer as 422 before anything is sent: the post-call success hook (a request) and the streaming iterator
# hook (a stream, checked BEFORE it is iterated — the stream object itself is `None`). The provider's own 422 is
# swallowed by then, so the refusal is a fixed sentence. 422 stays in the set below for the fallback guard too.
#   A FALLBACK's 422 is not its caller's: the first provider failed, so the request was never judged malformed. The
# deployment hook raises it for a plain request, and the router goes on to the next fallback — or, with none left,
# answers the first provider's own failure, as it does after any other status a fallback gives.
#
# THE UPSTREAM'S KEY AND ADDRESS NEVER REACH A CALLER — THE THIRD GUARD, BELOW (the UBC AI Gateway plan's F5; Rich,
# 2026-10-03 21:25: "Strip after costing, else record"). LiteLLM 1.98.0 forwards EVERY header a provider sends as
# `llm_provider-<header>` (litellm_core_utils/llm_response_utils/get_headers.py) — so through UBC's AI Gateway, itself
# a LiteLLM, every Manifest app and agent read the GATEWAY's key's budget and spend (`llm_provider-x-litellm-key-*`) and
# the address of whichever upstream answered (`llm_provider-x-litellm-model-api-base`). They are removed here — and
# NOTHING ELSE: `llm_provider-x-litellm-response-cost` stays, because LiteLLM prices the call from it
# (cost_calculator.py's get_response_cost_from_hidden_params, the plan's F4), and a strip that took it would move every
# gateway charge from UBC's price to the pin. Read in the pinned image, the two places a caller's headers come from:
#  - A REQUEST'S are re-read from `response._hidden_params["additional_headers"]` AFTER the post-call success hook
#    (proxy/common_request_processing.py, "get any updated response headers") — so that hook REMOVES them, below.
#  - A STREAM'S are built from the same dict BEFORE any hook sees the stream, and copied; the one hook after
#    (async_post_call_response_headers_hook) can only add or overwrite a header — so a stream's are EMPTIED: the
#    names reach the caller, never the values.
# A FAILURE forwards none of the upstream's headers at all (measured at the plan's sitting 2: a refused 400 and a
# 429 with no fallback carried no llm_provider-* header), so nothing is stripped there. NOT covered, and recorded for
# before production: a failure's BODY — the gateway's budget 429 reaches a caller with no fallback verbatim, its
# key's alias and `sk-...` last four included (the plan's [M5](e)) — and LiteLLM's own `x-litellm-*` headers.
#
# PRINTS NOTHING FROM A REQUEST — no message, key, header or prompt: one line at load (`make verify` reads the
# callback list instead, which proves it is REGISTERED and not merely imported), and one per refusal naming the
# status, the class and the request's trace id — which a client may name, so it is printed as `repr()` and cut,
# never as raw text that could forge a log line. It must never throw anything but the deliberate refusal: a guard
# that crashed on its own reading would turn every fallback into a failure, so every read is wrapped and a failed
# read ALLOWS.
import httpx
import litellm
import openai
from litellm.integrations.custom_logger import CustomLogger

# The provider refused the request as malformed. 413 is LiteLLM's too (it names Anthropic's and Replicate's 413 a
# BadRequestError); 422 is the provider's unprocessable request.
MALFORMED_STATUSES = frozenset({400, 413, 422})

# F5 (above): the upstream's own key headers — its budget, spend, limits — and the upstream address that answered, as
# LiteLLM forwards them. Matched on the lowercased name; the response cost is deliberately not one of them.
UPSTREAM_KEY_PREFIX = "llm_provider-x-litellm-key-"
UPSTREAM_HEADERS = frozenset({"llm_provider-x-litellm-model-api-base"})

# Only for an exception that carries no status: openai's BadRequestError covers LiteLLM 1.98.0's BadRequestError
# and every subclass of it (read in the running container at Task 6: ContentPolicyViolationError,
# ContextWindowExceededError, ImageFetchError, LiteLLMUnknownProvider, RejectedRequestError,
# UnsupportedParamsError) and its InvalidRequestError; openai's UnprocessableEntityError covers LiteLLM's.
MALFORMED_CLASSES = (openai.BadRequestError, openai.UnprocessableEntityError)

print(
    "manifest_guard: loaded — the capable model's fallback answers a provider that failed, "
    "never a request it refused as malformed (400, 413, 422)",
    flush=True,
)


# Where a request's walk is kept: attributes of its own logging object (above). The verdict, what the first provider
# answered, and what the latest fallback answered, with its step.
REFUSED = "_manifest_refused"
FIRST_ANSWER = "_manifest_first_answer"
FIRST_STATUS = "_manifest_first_status"
FALLBACK_ANSWER = "_manifest_fallback_answer"


class ManifestFallbackGuard(CustomLogger):
    async def async_pre_call_deployment_hook(self, kwargs, call_type):
        try:
            depth = kwargs.get("fallback_depth")
            if not isinstance(depth, int) or depth < 1:
                return None
            request = kwargs.get("litellm_logging_obj")
            if depth == 1:
                details = getattr(request, "model_call_details", None)
                _judge(request, details.get("exception") if isinstance(details, dict) else None)
            refused = getattr(request, REFUSED, False)
            answered = getattr(request, FIRST_ANSWER, None)
            trace = repr(str(kwargs.get("litellm_trace_id"))[:64])
            before = ""
            if depth > 1:
                step, said = getattr(request, FALLBACK_ANSWER, None) or (0, "")
                before = (
                    f", the fallback before it answered {said}"
                    if step == depth - 1
                    else ", the fallback before it was not called"
                ) + f"; fallback {depth}"
        except Exception as error:  # a read that fails ALLOWS the fallback — and says so
            print(f"manifest_guard: could not read a fallback ({type(error).__name__}); allowed", flush=True)
            return None
        if not refused:
            # ONE operator line per fallback ALLOWED (the UBC AI Gateway plan's whole-branch review, I3): the gateway's
            # budget spent (429), a key revoked or expired (401), the gateway down — each answered by a fallback,
            # silently but for this. The statuses and the classes only; never a provider's message.
            if answered is not None or before:
                print(
                    f"manifest_guard: allowed a fallback — its provider answered "
                    f"{answered or 'nothing seen'}{before}; trace {trace}",
                    flush=True,
                )
            return None
        print(
            f"manifest_guard: refused a fallback — its provider answered {answered}, "
            f"a request refused as malformed{f'; fallback {depth}' if depth > 1 else ''}; trace {trace}",
            flush=True,
        )
        raise _refusal(getattr(request, FIRST_STATUS, None), str(kwargs.get("model")))

    # Awaited by the router after a fallback failed and before the next is tried, with the FIRST provider's exception.
    # It decides only when step 1's hook never ran. LiteLLM logs and swallows whatever this raises, so it says so itself.
    async def log_failure_fallback_event(self, original_model_group, kwargs, original_exception):
        try:
            request = kwargs.get("litellm_logging_obj")
            if request is not None and not hasattr(request, REFUSED):
                _judge(request, original_exception)
        except Exception as error:
            print(f"manifest_guard: could not judge a skipped fallback ({type(error).__name__})", flush=True)

    # What a fallback itself answered, for the next step's operator line. LiteLLM swallows whatever this raises.
    async def async_post_call_failure_deployment_hook(self, request_data, exception, call_type, fallback_depth=None):
        try:
            if isinstance(fallback_depth, int) and fallback_depth >= 1:
                request = request_data.get("litellm_logging_obj")
                setattr(request, FALLBACK_ANSWER, (fallback_depth, _named(exception)))
        except Exception as error:
            print(f"manifest_guard: could not note a fallback's failure ({type(error).__name__})", flush=True)

    # A FALLBACK's swallowed 422 (F8, below), on a plain request: raised, so the router goes on to the next.
    async def async_post_call_success_deployment_hook(self, request_data, response, call_type):
        depth = request_data.get("fallback_depth")
        if response is not None or not isinstance(depth, int) or depth < 1:
            return None
        refusal = _refusal(422, str(request_data.get("model")), "this fallback could not process the request (422)")
        await self.async_post_call_failure_deployment_hook(request_data, refusal, call_type, depth)
        raise refusal

    # F8 (above): a provider's 422 leaves LiteLLM with no answer at all. Refused 422 here, never sent as `null`.
    # And F5 (above): a request's answer loses the upstream's key and address headers here, after it was priced.
    async def async_post_call_success_hook(self, data, user_api_key_dict, response):
        if response is None:
            print("manifest_guard: a provider's 422 left no answer; refused 422", flush=True)
            raise _unprocessable()
        try:
            forwarded = _forwarded(response)
            for name in [k for k in forwarded if _upstreams(k)]:
                del forwarded[name]
        except Exception as error:  # never fails a call; says so instead
            print(f"manifest_guard: could not strip the upstream's headers ({type(error).__name__})", flush=True)
        return response

    # F5 for a STREAM (above): its headers were built before any hook saw it, so the upstream's are emptied here.
    # A request's were already removed by the success hook, so this finds none of them and changes nothing.
    async def async_post_call_response_headers_hook(
        self, data, user_api_key_dict, response, request_headers=None, litellm_call_info=None
    ):
        try:
            return {k: "" for k in _forwarded(response) if _upstreams(k)} or None
        except Exception as error:  # never fails a call; says so instead
            print(f"manifest_guard: could not empty the upstream's headers ({type(error).__name__})", flush=True)
            return None

    # The same for a stream: the stream object itself is `None`, so it is checked BEFORE it is iterated, and the
    # refusal is raised at the first chunk the proxy asks for — before any byte of a stream is sent. Every other
    # stream passes through unchanged. Defining this hook on the class is what puts it in LiteLLM's iterator chain
    # (proxy/utils.py reads the class's own attributes).
    async def async_post_call_streaming_iterator_hook(self, user_api_key_dict, response, request_data):
        if response is None:
            print("manifest_guard: a provider's 422 left no stream; refused 422", flush=True)
            raise _unprocessable()
        async for item in response:
            yield item


def _forwarded(response):
    """The provider headers LiteLLM forwards for this answer — the dict itself, so a removal reaches the caller; `{}`
    for an answer that has none (a failure's `response` is None)."""
    hidden = getattr(response, "_hidden_params", None)
    if hidden is None and isinstance(response, dict):
        hidden = response.get("_hidden_params")
    headers = hidden.get("additional_headers") if isinstance(hidden, dict) else None
    return headers if isinstance(headers, dict) else {}


def _upstreams(name):
    """F5's headers: the upstream's key headers and the address that answered — never the response cost."""
    lowered = str(name).lower()
    return lowered.startswith(UPSTREAM_KEY_PREFIX) or lowered in UPSTREAM_HEADERS


def _status(failure):
    """The provider's own status, or None — never LiteLLM's class for it (above)."""
    status = getattr(failure, "status_code", None)
    return status if isinstance(status, int) else None


def _named(failure):
    """A failure as an operator line says it: its status and its class, never its message."""
    status = _status(failure)
    return f"{'no status' if status is None else status} ({type(failure).__name__})"


def _judge(request, failure):
    """Whether the FIRST provider refused this request as malformed, kept on the request's logging object. A failure
    that cannot be seen is not a refusal."""
    status = _status(failure)
    refused = isinstance(failure, MALFORMED_CLASSES) if status is None else status in MALFORMED_STATUSES
    setattr(request, REFUSED, refused)
    setattr(request, FIRST_ANSWER, None if failure is None else _named(failure))
    setattr(request, FIRST_STATUS, status)


def _refusal(status, model, message="the provider refused this request as malformed, so no fallback model answers it"):
    """The class LiteLLM gives the provider's status (the controller's ruling 3). The client never sees it — the
    router answers the ORIGINAL exception — but LiteLLM's ERROR line names it, so it says what happened."""
    if status == 422:
        # UnprocessableEntityError will not construct without a response (measured: openai's base reads its request).
        request = httpx.Request("POST", "https://gateway.invalid/v1/chat/completions")
        return litellm.UnprocessableEntityError(
            message=message, model=model, llm_provider="manifest", response=httpx.Response(422, request=request)
        )
    return litellm.BadRequestError(message=message, model=model, llm_provider="manifest")


def _unprocessable():
    """F8's refusal: what the client sees, streamed or not — `422`, `invalid_request_error`, code `"422"`, and a
    fixed message (the provider's own is swallowed by then). The streaming path takes its status from
    `status_code` (proxy/common_request_processing.py: `getattr(e, "status_code", 500)`), and a ProxyException
    carries only `code`, so both are set ([M3]: without `status_code` a stream is answered 500)."""
    from litellm.proxy._types import ProxyException  # at call time: the proxy imports this module while it loads

    refusal = ProxyException(
        message="the provider could not process this request (422), so it was not answered; correct the request",
        type="invalid_request_error",
        param=None,
        code=422,
    )
    refusal.status_code = 422
    return refusal


proxy_handler_instance = ManifestFallbackGuard()
