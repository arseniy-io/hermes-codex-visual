"""Exercise the packaged preference through the real Hermes loop and reopened history.

Run with the project's verified Python, the extracted plugin, and the staged
runtime files from that exact plugin. Model connections stay on loopback.
"""
from __future__ import annotations

import argparse
import atexit
from contextlib import contextmanager
from copy import deepcopy
import importlib
import importlib.abc
import importlib.util
import ipaddress
import os
from pathlib import Path
import runpy
import shutil
import sys
from tempfile import TemporaryDirectory
import threading
from unittest.mock import patch


PLUGIN = "hermes-codex-visual"
PREFERENCE = f"plugin.{PLUGIN}.commentary"
REQUIRED_PATCHES = (
    "agent.conversation_loop",
    "agent.history_commentary",
    "agent.chat_completion_helpers",
    "agent.turn_context",
    "agent.turn_response_intake",
    "agent.turn_finalizer",
    "agent.turn_tool_round",
    "agent.turn_truncation",
    "agent.stream_delivery",
    "agent.codex_runtime",
    "agent.codex_responses_adapter",
    "agent.transports.codex",
    "agent.transports.codex_app_server_session",
)
ASK = "Read the local acceptance fixture."
FOLLOWUP = "Confirm the fixture result from the previous turn."
FINAL = "The fixture was readable and the check is finished."
FOLLOWUP_FINAL = "The previous fixture result is still present."
COMMENT = "I will inspect the local fixture before answering."
THOUGHT = "Synthetic provider reasoning, distinct from ordinary commentary."
SIGNATURE = "signed-kimi-fixture-v1"
ENCRYPTED = "responses-reasoning-fixture-v1"
FILE_CONTENT = "HCV_ACCEPTANCE_FILE_CONTENT_7F43"
DISPLAY_FIELDS = ("text", "display_content", "display_commentary", "display_reasoning")
WIRE_ROUTES = ("chat-completions", "antigravity", "kimi-messages", "kimi-messages-unsigned", "gpt-responses", "bedrock-converse")


class RuntimeOverlay(importlib.abc.MetaPathFinder):
    def __init__(self, root):
        self.root = root

    def path(self, name):
        return self.root.joinpath(*name.split(".")).with_suffix(".py")

    def find_spec(self, fullname, path=None, target=None):
        source = self.path(fullname)
        if source.is_file():
            return importlib.util.spec_from_file_location(fullname, source)
        return None


def local_network_only(event, args):
    if event in {"socket.getaddrinfo", "socket.gethostbyname", "socket.gethostbyname_ex"}:
        host = args[0]
    elif event in {"socket.connect", "socket.sendto"}:
        address = args[1]
        host = address[0] if isinstance(address, tuple) else ""
    else:
        return
    if host is None or host in {"localhost", b"localhost"}:
        return
    try:
        if ipaddress.ip_address(host).is_loopback:
            return
    except ValueError:
        pass
    raise PermissionError(f"Acceptance test blocked a non-loopback network operation: {event}")


def isolate_environment(root, home):
    keep = {"PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "SYSTEMDRIVE", "LANG", "LC_ALL"}
    for name in list(os.environ):
        if name.upper() not in keep:
            del os.environ[name]
    for name in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMP", "TEMP"):
        os.environ[name] = str(root)
    os.environ.update(
        HERMES_HOME=str(home),
        HERMES_TEST_ISOLATION="1",
        HERMES_SKIP_ENV_FILE="1",
        HERMES_DISABLE_LAZY_INSTALLS="1",
        HERMES_SKIP_UPDATE_CHECK="1",
        PYTHONDONTWRITEBYTECODE="1",
        NO_PROXY="*",
    )
    sys.dont_write_bytecode = True
    sys.addaudithook(local_network_only)


def prepare_profile(home, backend):
    home.mkdir()
    plugin = home / "plugins" / PLUGIN
    plugin.mkdir(parents=True)
    # Registration loads the packaged Python backend, independent of installed plugins.
    for path in backend.iterdir():
        if path.suffix in {".py", ".yaml"} and path.is_file():
            shutil.copyfile(path, plugin / path.name)
    (home / "config.yaml").write_text(
        "model:\n  provider: custom\n  default: commentary-fixture\n"
        "  base_url: http://127.0.0.1:9/v1\n  context_length: 128000\n"
        "models_dev:\n  url: http://127.0.0.1:9/api.json\n"
        "updates:\n  check: false\n"
        "auxiliary:\n  title_generation:\n    enabled: false\n"
        "tools:\n  tool_search:\n    enabled: 'off'\n"
        f"plugins:\n  enabled:\n    - {PLUGIN}\n",
        encoding="utf-8",
    )
    fixture = home / "fixture.txt"
    fixture.write_text(FILE_CONTENT, encoding="utf-8")
    return fixture


def preference(enabled=None):
    from hermes_cli.plugin_rpc import plugin_rpc_handler

    suffix = "get" if enabled is None else "set"
    method = plugin_rpc_handler(f"{PREFERENCE}.{suffix}")
    assert callable(method), f"Missing packaged RPC handler {PREFERENCE}.{suffix}"
    params = {} if enabled is None else {"enabled": enabled}
    return method(params, session_id="fixture-setting")["enabled"]


@contextmanager
def observed_agent(home, db, session, *, base_url, provider, api_mode, model,
                   api_key="sk-hcv-fixture", interim=True, agent_provider=None, nonstream=False, toolset="file"):
    from run_agent import AIAgent

    live = {"text": [], "interim": [], "thinking": []}
    agent = AIAgent(
        base_url=base_url, api_key=api_key, provider=provider, api_mode=api_mode, model=model,
        quiet_mode=True, skip_context_files=True, skip_memory=True, skip_background_review=True,
        enabled_toolsets=[toolset], session_id=session, session_db=db, cwd=str(home),
    )
    if agent_provider:
        # The provider uses external-process routing. A loopback HTTP client serves
        # only as its completed-response stand-in in this fixture.
        agent.provider = agent_provider
    if nonstream:
        agent._disable_streaming = True
    agent.stream_delta_callback = live["text"].append
    agent.reasoning_callback = live["thinking"].append
    agent.interim_assistant_callback = (lambda value, **_: live["interim"].append(value)) if interim else None
    try:
        assert agent.api_mode == api_mode, (agent.provider, agent.api_mode)
        yield agent, live
    finally:
        agent.close()


def run_turn(home, db, session, *, history=None, **options):
    with observed_agent(home, db, session, **options) as (agent, live):
        user_input = ASK if history is None else FOLLOWUP
        return agent.run_conversation(user_input, conversation_history=history), live


def live_text(live, *keys):
    return "\n".join("".join(value for value in live[key] if isinstance(value, str)) for key in keys)


def check_live(result, live, enabled, *, final=FINAL, thinking=False, interim=True):
    assert result["final_response"] == final, (result["final_response"], result.get("error"))
    if interim:
        assert (COMMENT in live_text(live, "text", "interim")) is enabled, live
    if not enabled:
        assert COMMENT not in live_text(live, "text", "interim", "thinking"), live
        assert not result.get("response_previewed") and not result.get("response_reused")
    if thinking:
        assert THOUGHT in live_text(live, "thinking"), live


def rows_after_reopen(db, session, home, enabled, *, tool=True, final=FINAL):
    from gateway.session_controls import display_projection

    rows = db.get_messages(session)
    history = db.get_messages_as_conversation(session)
    display_history = db.get_messages_as_conversation(session, include_compacted=True)
    display = display_projection(display_history, home, image_urls=False)
    rendered = [row.get(key) for row in display if row.get("role") == "assistant" for key in DISPLAY_FIELDS]
    assert (COMMENT in str(rendered)) is enabled, rendered
    fallback = [row.get(key) for row in display if row.get("role") == "assistant"
                for key in ("content", "reasoning", "reasoning_content", "reasoning_details")]
    if not enabled:
        assert COMMENT not in str(fallback), fallback
    if final is not None:
        assert [row["content"] for row in rows if row["role"] == "assistant"][-1] == final, rows
        assert final in rendered, rendered
    # The switch controls presentation only. Both stored rows and replay history
    # keep the model text, including an App Server preamble on an interrupted turn.
    for source in (rows, history):
        notes = [row for row in source if row.get("role") == "assistant" and
                 any(COMMENT in (row.get(key) or "") for key in ("content", "reasoning"))]
        assert len(notes) == 1, f"{session}: expected one persisted comment, found {len(notes)}"
        note = notes[0]
        if session.startswith("app-server-"):
            assert (note.get("display_kind") == "hidden") is (not enabled), note
        if session.startswith("gpt-responses-"):
            assert COMMENT in note["reasoning"] and COMMENT in note["reasoning_content"], note
            assert COMMENT in str(note["codex_message_items"]), note
    if THOUGHT in str(history):
        assert THOUGHT in str(rendered + fallback), rendered
    call_id = None
    if tool:
        calls = [call for row in rows for call in row.get("tool_calls") or []]
        replies = [row for row in rows if row.get("role") == "tool"]
        assert len(calls) == len(replies) == 1, rows
        call_id = calls[0]["id"]
        assert replies[0]["tool_call_id"] == call_id and FILE_CONTENT in replies[0]["content"], replies
        assert any(row.get("role") == "tool" for row in display), display
    return history, call_id


def first_assistant_blocks(messages):
    return next(row["content"] for row in messages if row.get("role") == "assistant")


def check_chat_wire(body, call_id):
    messages = body["messages"]
    owner = next(row for row in messages if any(call["id"] == call_id for call in row.get("tool_calls") or []))
    reply = next(row for row in messages if row.get("tool_call_id") == call_id)
    assert COMMENT in str(owner.get("content")), owner
    assert FILE_CONTENT in reply["content"], reply


def check_kimi_wire(body, call_id, *, signed=True):
    messages = body["messages"]
    owner = first_assistant_blocks(messages)
    tool_call = next(block for block in owner if block.get("type") == "tool_use")
    assert tool_call["id"] == call_id, owner
    assert {"type": "text", "text": COMMENT} in owner, owner
    if signed:
        assert {"type": "thinking", "thinking": THOUGHT, "signature": SIGNATURE} in owner, owner
    else:
        # Kimi's Messages-compatible API uses an unsigned empty thinking block
        # for replay when the provider did not return signed reasoning.
        assert set(owner[0]) == {"type", "thinking"} and owner[0]["type"] == "thinking", owner
        assert not owner[0]["thinking"].strip(), owner
    tool_results = [block for row in messages if isinstance(row.get("content"), list)
                    for block in row["content"] if block.get("type") == "tool_result"]
    assert len(tool_results) == 1 and tool_results[0]["tool_use_id"] == call_id, tool_results
    assert FILE_CONTENT in str(tool_results[0]["content"]), tool_results


def check_responses_wire(body, call_id):
    items = body["input"]
    assert any(item.get("type") == "reasoning" and item.get("encrypted_content") == ENCRYPTED for item in items), items
    assert any(item.get("type") == "message" and item.get("phase") == "commentary"
               and COMMENT in str(item.get("content")) for item in items), items
    assert any(item.get("type") == "function_call" and item.get("call_id") == call_id for item in items), items
    result = next(item for item in items if item.get("type") == "function_call_output" and item.get("call_id") == call_id)
    assert FILE_CONTENT in str(result["output"]), result


def check_responses_schema(body):
    from tests.fakes.providers.openai_responses import validate_request

    # Hermes' existing exact-item replay serializes bare output text. Its
    # Responses test oracle uses an SDK schema that also requires annotations.
    # Supply that default only to the oracle, leaving the captured wire intact.
    candidate = deepcopy(body)
    for item in candidate["input"]:
        if item.get("type") == "message" and item.get("role") == "assistant" and isinstance(item.get("content"), list):
            for content in item["content"]:
                if content.get("type") == "output_text":
                    content.setdefault("annotations", [])
    error = validate_request(candidate)
    assert error is None, str(error)[:600]


def check_bedrock_wire(record, call_id, *, signed_thought=None):
    messages = record["body"]["messages"]
    owner = first_assistant_blocks(messages)
    assert {"text": COMMENT} in owner, owner
    assert any(block.get("toolUse", {}).get("toolUseId") == call_id for block in owner), owner
    replies = [block["toolResult"] for row in messages for block in row["content"] if "toolResult" in block]
    assert len(replies) == 1 and replies[0]["toolUseId"] == call_id, replies
    assert FILE_CONTENT in str(replies[0]["content"]), replies
    if signed_thought is not None:
        assert owner[0].get("reasoningContent") == signed_thought, owner


def chat_server(file_args, *, repeat_tool=False):
    from tests.fakes.fake_llm_provider import FakeLLMServer, Text, ToolCall

    call = ToolCall("read_file", file_args, text=COMMENT)
    script = [call, Text(FINAL)]
    if repeat_tool:
        script.append(call)
    script.append(Text(FOLLOWUP_FINAL))
    return FakeLLMServer(script)


def kimi_server(file_args, *, signed=True):
    from tests.fakes.providers.anthropic_messages import AnthropicMessagesServer, Reply, Text, Thinking, ToolUse

    return AnthropicMessagesServer([
        Reply([*([Thinking(THOUGHT, SIGNATURE)] if signed else []), Text(COMMENT),
               ToolUse("read_file", file_args, "toolu_fixture_read")]),
        Reply([Thinking("Synthetic reasoning for the final answer.", f"{SIGNATURE}-final"), Text(FINAL)]),
        Reply([Text(FOLLOWUP_FINAL)]),
    ])


@contextmanager
def bedrock_server(file_args):
    from agent.bedrock_adapter import reset_client_cache
    from tests.fakes.providers.bedrock_converse import FakeBedrock, Reasoning, Text, ToolUse, Turn, seq

    main_script = seq(
        Turn([Reasoning(THOUGHT, "YmVkcm9jay0x"), Text(COMMENT), ToolUse("read_file", file_args, "tooluse_fixture")]),
        Turn([Reasoning("Synthetic Bedrock reasoning for the final answer.", "YmVkcm9jay0y"), Text(FINAL)]),
        Turn([Text(FOLLOWUP_FINAL)]),
    )
    def respond(record):
        if not record["body"].get("toolConfig"):
            return Turn([Text("Auxiliary Bedrock fixture response.")])
        return main_script(record)

    # Each scenario gets a different loopback endpoint. The production adapter
    # holds clients by region, so discard that case's clients on exit.
    reset_client_cache()
    try:
        with FakeBedrock(respond) as server, patch.dict(os.environ, server.client_env()):
            yield server
    finally:
        reset_client_cache()


@contextmanager
def responses_server(file_args):
    from openai.types.responses import ResponseReasoningSummaryTextDeltaEvent
    from tests.fakes.providers import openai_responses as fake

    from itertools import count

    # Keep the fake provider's generated IDs identical in both runs. Compare
    # actual captured request items below without rewriting any ID on replay.
    ids = count()
    build = fake._built_item

    def fixed_ids(item, index):
        built = build(item, index)
        updates = {"id": f"{built.id.split('_')[0]}_fixture_{next(ids)}"}
        if built.type == "function_call":
            updates["call_id"] = "call_fixture_read"
        return built.model_copy(update=updates)

    item_events = fake._item_events

    def with_reasoning_delta(item, index, sequence):
        events = item_events(item, index, sequence)
        if item.type == "reasoning" and item.summary:
            # The base fixture puts summaries only in completed output items.
            # Send the separate live event too, as GPT does when summarizing.
            finished = events.pop()
            events.append(ResponseReasoningSummaryTextDeltaEvent(
                type="response.reasoning_summary_text.delta", item_id=item.id, output_index=index,
                summary_index=0, delta=item.summary[0].text, sequence_number=finished.sequence_number,
            ))
            events.append(finished.model_copy(update={"sequence_number": sequence()}))
        return events

    with patch.object(fake, "_built_item", fixed_ids), patch.object(fake, "_item_events", with_reasoning_delta), fake.FakeResponsesServer([
        fake.Turn([fake.Reasoning(ENCRYPTED, THOUGHT), fake.Message(COMMENT, phase="commentary"),
                   fake.FunctionCall("read_file", file_args)]),
        fake.Turn([fake.Message(FINAL, phase="final_answer")]),
        fake.Turn([fake.Message(FOLLOWUP_FINAL, phase="final_answer")]),
    ]) as server:
        yield server


def check_context(items, *, followup):
    for text in (ASK, COMMENT, FILE_CONTENT, FINAL, FOLLOWUP):
        expected = 1 if followup or text not in (FINAL, FOLLOWUP) else 0
        assert str(items).count(text) == expected, (text, items)


def model_inputs(bodies):
    # Session IDs and dates can differ in the system prompt. Compare all
    # conversational items, including complete arguments and tool results.
    inputs = [[row for row in body.get("input", body.get("messages")) if row.get("role") != "system"]
              for body in bodies]
    check_context(inputs[1], followup=False)
    check_context(inputs[2], followup=True)
    return inputs


def check_provider_switch(history, call_id, route):
    """Translate a real reopened conversation, without opening a second model connection."""
    if route not in ("gpt-responses", "kimi-messages", "chat-completions"):
        return None
    from agent.reasoning_params import ReasoningParamsMixin
    from agent.transports.chat_completions import ChatCompletionsTransport
    from agent.turn_context import build_api_messages
    from providers import get_provider_profile

    class ReplayAgent(ReasoningParamsMixin):
        api_mode = "chat_completions"
        ephemeral_system_prompt = ""
        _current_turn_timestamp = None
        _session_db = None
        session_id = "fixture-switch"

    agent = ReplayAgent()
    prefix = deepcopy(history)
    if route == "gpt-responses":
        agent.provider, agent.model, agent.base_url = "kimi-coding", "k3", "https://api.kimi.com/coding/v1"
    else:
        agent.provider, agent.model = "gemini", "gemini-3.1-pro"
        agent.base_url = "https://generativelanguage.googleapis.com/v1beta"
        if route == "chat-completions":
            # Also exercise a signature-bearing Gemini call on a copy.
            call = next(call for row in prefix for call in row.get("tool_calls", []) if call["id"] == call_id)
            call["extra_content"] = {"google": {"thought_signature": "fixture-signature"}}
    agent._provider_profile = get_provider_profile(agent.provider)
    assert agent._provider_profile is not None, agent.provider
    prefix.append({"role": "user", "content": FOLLOWUP})
    messages, _ = build_api_messages(
        agent, prefix, current_turn_user_idx=len(history), ext_prefetch_cache=None,
        plugin_user_context=None, moa_config=None, active_system_prompt="Stable fixture prompt.",
    )
    kwargs = ChatCompletionsTransport().build_kwargs(
        agent.model, messages, provider_name=agent.provider, provider=agent.provider,
        provider_profile=agent._provider_profile, base_url=agent.base_url,
        reasoning_config={"enabled": True, "effort": "high"}, session_id=agent.session_id,
    )
    rows = kwargs["messages"]
    check_context(rows, followup=True)
    owner = next(row for row in rows if row.get("tool_calls"))
    assert owner["tool_calls"][0]["id"] == call_id
    assert any(row.get("tool_call_id") == call_id and FILE_CONTENT in row["content"] for row in rows)
    if agent.provider == "kimi-coding":
        assert THOUGHT in owner["reasoning_content"] and COMMENT in owner["reasoning_content"], owner
        return rows

    from agent.gemini_native_adapter import build_gemini_request
    import run_agent

    adapter = Path(run_agent.__file__).parent / "plugins/model-providers/gemini/interactions.py"
    steps, _ = runpy.run_path(str(adapter))["build_input_steps"](rows)
    contents = build_gemini_request(messages=rows, model=agent.model)["contents"]
    for items in (steps, contents):
        check_context(items, followup=True)
    step_call = next(step for step in steps if step["type"] == "function_call")
    step_result = next(step for step in steps if step["type"] == "function_result")
    assert step_call["id"] == step_result["call_id"] == call_id
    call = next(part for row in contents for part in row["parts"] if "functionCall" in part)
    result = next(part["functionResponse"] for row in contents for part in row["parts"] if "functionResponse" in part)
    assert call["functionCall"]["id"] == result["id"] == call_id
    assert result["response"] == step_result["result"] and FILE_CONTENT in str(result["response"])
    if route == "chat-completions":
        assert call["thoughtSignature"] == "fixture-signature"
        assert any(step.get("signature") == "fixture-signature" for step in steps)
    return rows, steps, contents


def exercise_wire_route(home, fixture, route, enabled, *, interim=True, nonstream=False):
    from hermes_state import SessionDB

    file_args = {"path": str(fixture)}
    options = dict(provider="custom", api_mode="chat_completions", model="commentary-fixture",
                   interim=interim, nonstream=nonstream)
    is_kimi = route in {"kimi-messages", "kimi-messages-unsigned"}
    if route == "antigravity":
        options["agent_provider"] = "antigravity-oauth"
    elif is_kimi:
        options.update(provider="kimi-coding", api_mode="anthropic_messages", model="kimi-k2-thinking", api_key="sk-kimi-hcv-fixture")
    elif route == "gpt-responses":
        options.update(api_mode="codex_responses", model="gpt-5.5")
    elif route == "bedrock-converse":
        options.update(provider="bedrock", api_mode="bedrock_converse", model="deepseek.v3-v1:0", api_key="aws-sdk")
    factory = {"chat-completions": chat_server, "antigravity": chat_server, "kimi-messages": kimi_server,
               "kimi-messages-unsigned": lambda args: kimi_server(args, signed=False),
               "gpt-responses": responses_server, "bedrock-converse": bedrock_server}[route]
    session = f"{route}-{int(enabled)}-{int(interim)}-{int(nonstream)}"
    db_path = home / f"{session}.db"
    with factory(file_args) as server:
        options["base_url"] = server.endpoint if route == "bedrock-converse" else server.base_url
        db = SessionDB(db_path=db_path)
        try:
            result, live = run_turn(home, db, session, **options)
            try:
                check_live(result, live, enabled, thinking=route in {"kimi-messages", "gpt-responses", "bedrock-converse"},
                           interim=interim)
            except AssertionError as failure:
                if route == "bedrock-converse":
                    failure.add_note(str([
                        (record.get("op"), bool(record["body"].get("toolConfig")), record.get("rejected"),
                         [sorted(block) for block in record.get("emitted") or []]) for record in server.snapshot()
                    ]))
                raise
        finally:
            db.close()
        db = SessionDB(db_path=db_path)
        try:
            history, call_id = rows_after_reopen(db, session, home, enabled)
            switched = check_provider_switch(history, call_id, route)
            followup, _ = run_turn(home, db, session, history=history, **options)
            assert followup["final_response"] == FOLLOWUP_FINAL, followup.get("error")
        finally:
            db.close()

        if route == "bedrock-converse":
            requests = [record for record in server.snapshot() if record["body"].get("toolConfig")]
            assert len(requests) == 3, [record.get("rejected", record.get("op")) for record in server.snapshot()]
            assert all(record["op"] == "ConverseStream" and record["model"] == options["model"]
                       and not record.get("rejected") for record in requests), [
                           (record.get("op"), record.get("rejected")) for record in requests]
            check_bedrock_wire(requests[1], call_id, signed_thought=requests[0]["emitted"][0]["reasoningContent"])
            # The installed runtime does not restore Bedrock signatures from DB
            # yet. This path verifies tool pairing on resume, as on the baseline.
            check_bedrock_wire(requests[2], call_id)
            print(f"pass {route} commentary={enabled} live/reopen/replay and in-turn signature", flush=True)
            return model_inputs([request["body"] for request in requests])

        requests = server.main_requests()
        assert len(requests) == 3, (route, len(requests))
        bodies = [request["body"] for request in requests] if is_kimi else requests
        if is_kimi:
            assert all(body.get("stream") is True for body in bodies)
            assert all(request["model"] == options["model"] for request in bodies), bodies
            assert all(request["path"].endswith("/v1/messages") for request in requests)
            for body in bodies[1:]:
                check_kimi_wire(body, call_id, signed=route == "kimi-messages")
            errors = server.schema_errors()
            # Validate an oracle-only copy with the single Kimi extension mapped
            # to Anthropic's schema. The captured request and agent are unchanged.
            if route == "kimi-messages-unsigned":
                from tests.fakes.providers.anthropic_messages import validate_request
                errors = []
                for i, request in enumerate(requests):
                    oracle = deepcopy(request["body"])
                    if i:
                        first_assistant_blocks(oracle["messages"])[0]["signature"] = SIGNATURE
                    if problems := validate_request(oracle, beta=bool(request["headers"].get("anthropic-beta"))):
                        errors.append((i, problems))
            assert not errors, errors
        elif route == "gpt-responses":
            assert all(request.get("stream") is True for request in requests)
            for body in requests:
                check_responses_schema(body)
            for body in requests[1:]:
                check_responses_wire(body, call_id)
        else:
            for body in requests:
                assert bool(body.get("stream")) is (route != "antigravity"), (route, body.get("stream"))
            for body in requests[1:]:
                check_chat_wire(body, call_id)
    if nonstream:
        route += "-nonstreaming-loop"
    print(f"pass {route} commentary={enabled} interim_callback={interim} live/reopen/replay", flush=True)
    return model_inputs(bodies), switched


def app_server_client(home, terminal_status):
    from tests.agent.transports.test_codex_app_server_session import FakeClient

    client = FakeClient()
    terminal = {"threadId": "t", "turnId": "tu1"}

    def agent_message(item_id, text, phase=None):
        client.queue_notification("item/agentMessage/delta", **terminal, itemId=item_id, delta=text)
        item = {"type": "agentMessage", "id": item_id, "text": text}
        if phase is not None:
            item["phase"] = phase
        client.queue_notification("item/completed", **terminal, item=item)

    client.queue_notification("turn/started", threadId="t", turn={"id": "tu1"})
    # Legacy App Server emits unphased preambles, so item/started is the
    # first boundary that classifies one as commentary.
    agent_message("comment", COMMENT)
    command = {"type": "commandExecution", "id": "cmd-fixture", "command": "fixture-read",
               "cwd": str(home), "status": "inProgress", "commandActions": []}
    client.queue_notification("item/started", **terminal, item=command)
    if terminal_status == "completed":
        client.queue_notification("item/completed", **terminal,
                                  item={**command, "status": "completed", "aggregatedOutput": FILE_CONTENT, "exitCode": 0})
        agent_message("final", FINAL, "final_answer")
    if terminal_status == "abort-marker":
        agent_message("abort", "<turn_aborted>", "commentary")
    else:
        client.queue_notification("turn/completed", threadId="t",
                                  turn={"id": "tu1", "status": terminal_status, "error": None})
    return client


def exercise_app_server(home, enabled, *, terminal_status="completed"):
    from agent.transports import codex_app_server_session
    from hermes_state import SessionDB

    client = app_server_client(home, terminal_status)
    interrupted = terminal_status != "completed"
    session = f"app-server-{int(enabled)}-{terminal_status}"
    db_path = home / f"{session}.db"
    db = SessionDB(db_path=db_path)
    try:
        with patch.object(codex_app_server_session, "CodexAppServerClient", return_value=client):
            result, live = run_turn(home, db, session, provider="openai", api_mode="codex_app_server",
                                    model="gpt-5.5", base_url="http://127.0.0.1:9/v1")
        assert any(method == "turn/start" for method, _ in client.requests), client.requests
        if interrupted:
            # Only a local user stop sets the wrapper's interrupted flag.
            assert result["completed"] is False and result["partial"] is True, result
            assert not result["final_response"], result
            if terminal_status == "abort-marker":
                assert "turn_aborted" in str(result["error"]), result
            assert COMMENT not in live_text(live, "text", "interim", "thinking"), live
        else:
            check_live(result, live, enabled)
    finally:
        db.close()
    db = SessionDB(db_path=db_path)
    try:
        rows_after_reopen(db, session, home, enabled, tool=not interrupted, final=None if interrupted else FINAL)
    finally:
        db.close()
    print(f"pass gpt-app-server commentary={enabled} terminal={terminal_status} live/reopen", flush=True)


def exercise_reenabled(home, fixture):
    from hermes_state import SessionDB

    session = "enable-on-existing-agent"
    with chat_server({"path": str(fixture)}, repeat_tool=True) as server, SessionDB(db_path=home / f"{session}.db") as db:
        with observed_agent(home, db, session, base_url=server.base_url, provider="custom",
                            api_mode="chat_completions", model="commentary-fixture") as (agent, live):
            first = agent.run_conversation(ASK)
            check_live(first, live, False)
            assert preference(True) is True and preference() is True
            for observed in live.values():
                observed.clear()
            second = agent.run_conversation(FOLLOWUP, conversation_history=first["messages"])
            check_live(second, live, True, final=FOLLOWUP_FINAL)
            requests = server.main_requests()
            assert len(requests) == 4, len(requests)
            first_id = next(row["tool_calls"][0]["id"] for row in requests[1]["messages"] if row.get("tool_calls"))
            check_chat_wire(requests[2], first_id)
            check_chat_wire(requests[3], first_id)
            assert str(requests[3]["messages"]).count(COMMENT) == 2
    print("pass switched on again for the same agent on its next turn", flush=True)


def exercise_tool_reply_fallback(enabled):
    from types import SimpleNamespace
    from agent.turn_empty_response import recover_empty_response
    from agent.turn_tool_round import stage_tool_call_message
    from tests.agent.test_setup_beat_card_round import _agent, _call

    for tool, can_finish in (("memory", True), ("setup_beat", True), ("read_file", False)):
        agent = _agent()
        agent._hcv_quiet_commentary = not enabled
        agent._hold_stream = False
        messages = [{"role": "user", "content": ASK}]
        staged, _ = stage_tool_call_message(
            agent, assistant_message=SimpleNamespace(content=FINAL, tool_calls=[_call(tool)], reasoning=None),
            finish_reason="tool_calls", messages=messages,
        )
        messages.extend([staged, {"role": "tool", "tool_call_id": f"call_{tool}", "content": "{}"}])
        verdict = recover_empty_response(
            agent, SimpleNamespace(content="", tool_calls=None, reasoning=None), None, "stop", final_response="",
            messages=messages, api_messages=[], conversation_history=[], active_system_prompt="", api_call_count=2,
            turn_exit_reason=None, preflight_compression_blocked=False,
        )
        assert (verdict.final_response == FINAL) is can_finish, (tool, verdict)
        if can_finish:
            assert verdict.action == "break" and verdict.turn_exit_reason == "fallback_prior_turn_content", verdict

    agent = _agent()
    agent._hcv_quiet_commentary = not enabled
    agent._hold_stream = False
    staged, _ = stage_tool_call_message(
        agent, assistant_message=SimpleNamespace(content="[memory]", tool_calls=[_call("read_file")], reasoning=None),
        finish_reason="tool_calls", messages=[],
    )
    assert not staged.get("api_content") and not staged.get("content") and staged["tool_calls"], staged
    print(f"pass housekeeping/setup reply and bare tool marker commentary={enabled}", flush=True)


def exercise_recovered_reply(home, enabled):
    """A housekeeping tool can carry the only final answer before an empty or silent follow-up."""
    from gateway.session_controls import display_projection
    from hermes_state import SessionDB
    from tests.fakes.fake_llm_provider import FakeLLMServer, Text, ToolCall

    for ending in ("", "NO_REPLY"):
        session = f"recovered-{int(enabled)}-{ending or 'empty'}"
        script = [ToolCall("todo_list", {}, text=FINAL), Text(ending)]
        with FakeLLMServer(script) as server, SessionDB(db_path=home / f"{session}.db") as db:
            with observed_agent(home, db, session, base_url=server.base_url, provider="custom",
                                api_mode="chat_completions", model="commentary-fixture", toolset="todo") as (agent, live):
                agent._silence_marker_needs_reply = True
                result = agent.run_conversation(ASK)
                assert result["completed"] and result["final_response"] == FINAL, (ending, result.get("error"))
                if not enabled:
                    assert FINAL not in live_text(live, "text", "interim", "thinking"), live
                    assert not result["response_previewed"] and not result["response_reused"]
                display = display_projection(db.get_messages_as_conversation(session), home, image_urls=False)
                answers = [row.get("text") for row in display if row.get("role") == "assistant"]
                assert FINAL in answers, answers
                if not enabled:
                    assert answers.count(FINAL) == 1, answers
    print(f"pass recovered final after empty response and silence marker commentary={enabled}", flush=True)


def run_suite(home, fixture, routes):
    from agent.transports import registered_api_modes
    from hermes_cli.runtime_provider import _detect_api_mode_for_url
    from providers import get_provider_profile, register_provider
    from providers.base import ProviderProfile
    from hermes_state import SessionDB

    assert _detect_api_mode_for_url("https://api.kimi.com/coding") == "anthropic_messages"
    assert registered_api_modes() == {"chat_completions", "anthropic_messages", "codex_responses", "bedrock_converse"}
    register_provider(ProviderProfile(
        name="antigravity-oauth", auth_type="external_process", base_url="agy://local",
        api_mode="chat_completions", process_command="fixture-process-not-executed",
    ))
    assert get_provider_profile("antigravity-oauth").supports_streaming is None

    assert preference() is True, "Existing profiles must default to enabled"
    reference = {}
    for enabled in (True, False):
        if not enabled:
            assert preference(False) is False
        assert preference() is enabled
        exercise_tool_reply_fallback(enabled)
        if "chat-completions" in routes:
            exercise_recovered_reply(home, enabled)
        for route in routes:
            replay = exercise_wire_route(home, fixture, route, enabled)
            if enabled:
                reference[route] = replay
            else:
                assert reference[route] == replay, f"{route}: model input changed when commentary was disabled"
                print(f"pass {route} matching model inputs for tool replay and next turn", flush=True)
        if "gpt-responses" in routes:
            exercise_app_server(home, enabled)
    if "gpt-responses" in routes:
        # An ACP-style consumer has reasoning but no interim handler. Responses
        # must never fall back to emitting commentary as reasoning while disabled.
        exercise_wire_route(home, fixture, "gpt-responses", False, interim=False)
        exercise_wire_route(home, fixture, "gpt-responses", False, interim=False, nonstream=True)
        exercise_app_server(home, False, terminal_status="interrupted")
        exercise_app_server(home, False, terminal_status="abort-marker")
    if "chat-completions" in routes:
        old_session = "chat-completions-1-1-0"
        with SessionDB(db_path=home / f"{old_session}.db") as db:
            rows_after_reopen(db, old_session, home, True, final=FOLLOWUP_FINAL)
        exercise_reenabled(home, fixture)
    else:
        assert preference(True) is True and preference() is True
    print("pass default-on, switch-off, and switch-on again", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("runtime", "backend", "overlay", "scratch"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--deps", type=Path, help="isolated directory containing optional pinned test packages")
    parser.add_argument("--route", action="append", choices=WIRE_ROUTES, help="exercise only the named provider path(s)")
    args = parser.parse_args()
    runtime, backend, overlay_path, scratch = (getattr(args, name).resolve(strict=True)
                                               for name in ("runtime", "backend", "overlay", "scratch"))
    assert (runtime / "run_agent.py").is_file(), runtime
    assert all((backend / name).is_file() for name in ("plugin.yaml", "__init__.py", "assistant.py", "activity.py")), backend
    assert scratch.is_dir(), scratch
    live_homes = [runtime, Path.home() / ".hermes"]
    if os.environ.get("LOCALAPPDATA"):
        live_homes.append(Path(os.environ["LOCALAPPDATA"]) / "hermes")
    if os.environ.get("HERMES_HOME"):
        live_homes.append(Path(os.environ["HERMES_HOME"]))
    assert not any(scratch.is_relative_to(home.resolve()) for home in live_homes), scratch

    overlay = RuntimeOverlay(overlay_path)
    for name in REQUIRED_PATCHES:
        assert overlay.path(name).is_file(), f"Missing staged module: {overlay.path(name)}"
    for name in (*REQUIRED_PATCHES, "run_agent", "hermes_state"):
        assert name not in sys.modules, f"Imported before isolation: {name}"

    # Preserve a clean output handle because the TUI sidecar redirects stdout on import.
    output, exception_hook, thread_exception_hook = sys.stdout, sys.excepthook, threading.excepthook
    directory = TemporaryDirectory(prefix="hcv-transport-", dir=scratch)
    # Hermes has shutdown handlers that revisit the profile tree. Register our
    # cleanup first so the profile disappears after those handlers finish.
    atexit.register(directory.cleanup)
    root = Path(directory.name)
    home = root / "hermes-test-profile"
    isolate_environment(root, home)
    fixture = prepare_profile(home, backend)
    sys.path.insert(0, str(runtime))
    if args.deps is not None:
        sys.path.insert(1, str(args.deps.resolve(strict=True)))
    sys.meta_path.insert(0, overlay)
    try:
        # Match Hermes' CLI/gateway startup before a provider SDK imports and
        # caches the original SSLContext class.
        from agent.ssl_verify import install_truststore

        install_truststore()
        for name in REQUIRED_PATCHES:
            loaded = importlib.import_module(name)
            assert Path(loaded.__file__).resolve() == overlay.path(name), (name, loaded.__file__)
        run_suite(home, fixture, args.route or WIRE_ROUTES)
    finally:
        sys.stdout = output
        sys.excepthook = exception_hook
        threading.excepthook = thread_exception_hook
        if runtime_logging := sys.modules.get("hermes_logging"):
            runtime_logging._reset_queued_handlers()


if __name__ == "__main__":
    main()
