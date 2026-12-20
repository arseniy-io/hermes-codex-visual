import contextvars
from pathlib import Path
import sys
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import os
import subprocess

from hermes_constants import set_hermes_home_override, reset_hermes_home_override
from hermes_state import SessionDB
from tools.delegate_tool_child_run import _attach_child, _detach_child
from tools.delegate_tool_dispatch import _Batch, _execute_and_aggregate
from tui_gateway.hcv_stop_tree import Checkpoints, NativeTreeAdapter, TreeControl


class Agent:
    def __init__(self, **kwargs):
        self.session_id, self._session_db = kwargs['session_id'], kwargs['session_db']
        self.provider, self.model, self.base_url, self.api_key = 'fixture', 'fixture', 'http://127.0.0.1:1', 'fixture'
        self._current_task_id = self.session_id
        self._process_owner_task_ids = set()
        self._active_children, self._active_children_lock = [], threading.Lock()
        self._interrupt_requested = False
        self._hard_interrupt_requested = threading.Event()
        self._session_init_model_config = {}
        self._print_fn = lambda *a, **kw: None
        self.tool_progress_callback = kwargs.get('tool_progress_callback')
        self.started = threading.Event()
        self.original = kwargs.get('original', False)
        self.closed = False
        self.prompts = []
    def hard_interrupt(self, *a, **kw):
        self._interrupt_requested = True
        self._hard_interrupt_requested.set()
        return True
    def clear_interrupt(self, **kw):
        self._interrupt_requested = False
        self._hard_interrupt_requested.clear()
    def get_activity_summary(self):
        return {'api_call_count': 1, 'last_activity_ts': time.time()}
    def run_conversation(self, user_message, conversation_history=None, **kwargs):
        self.started.set()
        self.prompts.append((user_message, conversation_history))
        self._session_db.append_messages_batch(self.session_id, [{'role': 'user', 'content': user_message}])
        if self.original:
            assert self._hard_interrupt_requested.wait(5)
            return {'interrupted': True, 'final_response': 'Operation interrupted.', 'messages': [{'role': 'user', 'content': user_message}]}
        assert 'PRESERVED_GOAL_' + self.session_id in user_message
        if self.session_id == 'queued':
            assert conversation_history == [], 'Never-started child has no user history; goal must come from checkpoint'
        answer = 'RESUMED_' + self.session_id
        self._session_db.append_messages_batch(self.session_id, [{'role': 'assistant', 'content': answer}])
        return {'completed': True, 'interrupted': False, 'final_response': answer, 'messages': [], 'api_calls': 1}
    def close(self):
        if not self.closed and getattr(self, '_owns_session_db', False):
            from hermes_state_registry import release_or_close
            release_or_close(self._session_db)
        self.closed = True


def test_native_max_one_queued_child_stop_continue_preserves_both_ids_and_empty_history_goal(tmp_path, monkeypatch):
    _queued_resume(tmp_path, monkeypatch, switched=False)


def test_native_switched_root_restores_each_childs_model_provider_and_history(tmp_path, monkeypatch):
    _queued_resume(tmp_path, monkeypatch, switched=True)


def _queued_resume(tmp_path, monkeypatch, *, switched):
    if os.environ.get('HCV_QUEUED_PEER') != '1':
        # The ordinary profile runtime keeps native header/probe handles until
        # interpreter shutdown. Give this complete lifecycle its own process,
        # then the parent can clean its private directory after all handles close.
        runner = Path(__file__).resolve().parents[1] / 'run_tests.py'
        environment = dict(os.environ, HCV_QUEUED_PEER='1', HCV_CASE_HOME=str(tmp_path))
        selection = 'native_switched_root' if switched else 'native_max_one_queued'
        result = subprocess.run([sys.executable, '-B', str(runner), selection], env=environment,
                                capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=25)
        assert result.returncode == 0, result.stdout + result.stderr
        return
    from tools import delegate_tool as delegates, process_registry as processes
    from tools.delegate_tool_registry import _active_subagents, _active_subagents_lock
    home = tmp_path
    token = set_hermes_home_override(home)
    db = SessionDB(db_path=home / 'state.db')
    db.create_session('root', source='tui')
    root = Agent(session_id='root', session_db=db)
    root._delegate_depth = 0
    routes = {'first': ('openai-codex', 'gpt-test', 'https://gpt.invalid/v1'),
              'queued': ('kimi-coding', 'kimi-original', 'https://kimi.invalid/v1')}
    modes = {'first': 'codex_responses', 'queued': 'chat_completions'}
    if switched:
        root.provider, root.model, root.base_url = routes['first']
        root.api_mode = modes['first']
    children = []
    tasks = []
    try:
        for sid in ('first', 'queued'):
            db.create_session(sid, source='subagent', parent_session_id='root', model_config={'_delegate_from': 'root'})
            child = Agent(session_id=sid, session_db=db, original=True)
            if switched:
                child.provider, child.model, child.base_url = routes[sid]
                child.api_mode = modes[sid]
                child.api_key = 'private-old-key'
            child._subagent_id, child._task_name, child._agent_path = 'sa-' + sid, sid, '/root/' + sid
            child._hcv_original_goal = 'PRESERVED_GOAL_' + sid
            child._delegate_depth, child._delegate_role = 1, 'leaf'
            child._delegate_profile_home = home
            child._parent_session_id = 'root'
            child._delegation_id = 'same-original-batch'
            import weakref
            child._delegate_parent_ref = weakref.ref(root)
            _attach_child(root, child)
            _detach_child(root, child)  # the real async path detaches before registry/run admission
            children.append(child)
            tasks.append({'goal': child._hcv_original_goal, 'task_name': sid, 'agent_path': child._agent_path})
        batch = _Batch(tasks, [(i, t, c) for i, (t, c) in enumerate(zip(tasks, children))], root, {'model': 'fixture'},
                       None, 'leaf', 1, 'same-original-batch', [], [], '', 'runtime', object(), {}, True, time.monotonic())
        original_result = {}
        def run():
            original_result.update(_execute_and_aggregate(batch, honor_parent_interrupt=False))
        worker = threading.Thread(target=contextvars.copy_context().run, args=(run,), daemon=True)
        worker.start()
        assert children[0].started.wait(3)
        assert not children[1].started.is_set()
        session = {'agent': root, 'session_key': 'root', 'profile_home': str(home), 'history_lock': threading.Lock(),
                   'running': False, 'transport': object()}
        server = SimpleNamespace(_retire_turn_marker=lambda *a: None, _interrupt_session_turn=lambda *a: root.hard_interrupt())
        adapter = NativeTreeAdapter(server, 'runtime', session)
        controller = TreeControl(Checkpoints(home / 'cache/hcv-stop-checkpoints'), adapter)
        stopped = controller.stop(adapter.owner, timeout=3)
        worker.join(3)
        assert stopped['state'] == 'stopped', stopped
        assert {n['stored_id'] for n in stopped['nodes']} == {'first', 'queued'}
        assert all(n['resumable'] and n['outcome']['status'] == 'interrupted' for n in stopped['nodes'])
        assert not children[1].started.is_set() and db.get_messages('queued') == []
        assert {n['goal'] for n in stopped['nodes']} == {'PRESERVED_GOAL_first', 'PRESERVED_GOAL_queued'}
        # A live switch keeps the root session, changes its route, and must
        # not change either the old GPT child or the other Kimi model.
        resolved = []
        if switched:
            from hermes_cli import runtime_provider
            from hermes_constants import hermes_home_key
            root.provider, root.model, root.base_url = 'kimi-coding', 'kimi-new', routes['queued'][2]
            root.api_mode = modes['queued']
            root.api_key = 'fresh-root-key'
            def resolve(*, requested, target_model):
                resolved.append((requested, target_model, hermes_home_key()))
                return {'provider': requested, 'model': target_model, 'api_key': 'fresh-child-key',
                        'base_url': routes['first'][2], 'api_mode': 'codex_responses'}
            monkeypatch.setattr(runtime_provider, 'resolve_runtime_provider', resolve)
            text = controller.store.path(adapter.owner).read_text(encoding='utf-8')
            assert 'private-old-key' not in text and '.invalid' not in text
        # Actual native builder, route selection, lifecycle, and async registry.
        constructed = []
        def factory(**kwargs):
            child = Agent(**kwargs)
            child.provider, child.model = kwargs['provider'], kwargs['model']
            child.base_url, child.api_key = kwargs['base_url'], kwargs['api_key']
            child.api_mode = kwargs['api_mode']
            constructed.append(child)
            return child
        monkeypatch.setattr(delegates, '_resolve_child_credential_pool', lambda *a, **kw: None)
        monkeypatch.setattr(delegates, '_get_max_concurrent_children', lambda: 1)
        monkeypatch.setattr(delegates, '_load_config', lambda: {'max_iterations': 5})
        from tools.delegate_tree_resume import resume_children
        adapter.unfence(stopped)
        with patch.dict(sys.modules, {'run_agent': SimpleNamespace(AIAgent=factory)}):
            receipts = resume_children(root, stopped, ui_session_id='runtime', owner_transport=session['transport'], owner_session_record=session)
        deadline = time.monotonic() + 5
        from tools.async_delegation import has_live_for_session
        while time.monotonic() < deadline:
            if all(c.closed for c in constructed) and not has_live_for_session(parent_session_id='root', profile_home=home):
                break
            time.sleep(.01)
        assert {r['stored_id'] for r in receipts} == {'first', 'queued'}
        assert len({r['delegation_id'] for r in receipts}) == 1
        assert {c._subagent_id for c in constructed} == {'sa-first', 'sa-queued'}
        assert len(constructed) == 2 and all(len(c.prompts) == 1 for c in constructed)
        by_id = {c.session_id: c for c in constructed}
        assert [m['content'] for m in by_id['first'].prompts[0][1]].count('PRESERVED_GOAL_first') == 1
        if switched:
            assert resolved == [('openai-codex', 'gpt-test', hermes_home_key(home))]
            assert (root.provider, root.model, root.api_key) == ('kimi-coding', 'kimi-new', 'fresh-root-key')
            assert {sid: (c.provider, c.model, c.base_url) for sid, c in by_id.items()} == routes
            assert {sid: c.api_mode for sid, c in by_id.items()} == modes
            assert by_id['first'].api_key == 'fresh-child-key'
            assert by_id['queued'].api_key == 'fresh-root-key'
        else:
            assert all((c.provider, c.model) == ('fixture', 'fixture') for c in constructed)
        assert not has_live_for_session(parent_session_id='root', profile_home=home)
        assert all(any(m['content'] == 'RESUMED_' + sid for m in db.get_messages(sid)) for sid in ('first', 'queued'))
    finally:
        for child in children:
            child.hard_interrupt()
        db.close()
        from hermes_state_registry import close_all_under
        close_all_under(tmp_path)
        reset_hermes_home_override(token)


def test_resume_route_distinguishes_modes_and_transport_args_on_one_endpoint(monkeypatch):
    from hermes_constants import get_hermes_home
    from hermes_cli import providers
    from tools import delegate_tool as delegates
    from tools.delegate_tree_resume import _resume_route, route_fingerprint
    home = get_hermes_home()
    parent = SimpleNamespace(provider='kimi-coding', model='new', api_mode='anthropic_messages',
                             base_url='https://kimi.invalid/v1', _delegate_profile_home=home)
    child = SimpleNamespace(provider=parent.provider, model='old', api_mode='chat_completions', base_url=parent.base_url)
    node = {'provider': child.provider, 'model': child.model, 'route_fingerprint': route_fingerprint(child)}
    def resolve(config, root):
        assert root is parent and config == {'provider': child.provider, 'model': child.model}
        return dict(vars(child), api_key='fresh')
    monkeypatch.setattr(delegates, '_resolve_delegation_credentials', resolve)
    assert _resume_route(node, parent, home)['override_api_mode'] == 'chat_completions'
    parent.api_mode = 'chat_completions'
    assert _resume_route(node, parent, home) == {}
    parent.acp_command = child.acp_command = 'fixture'
    parent.acp_args, child.acp_args = ['--profile', 'a'], ['--profile', 'b']
    assert route_fingerprint(parent) != route_fingerprint(child)
    parent.acp_args = child.acp_args
    parent.provider = child.provider = 'nous'
    parent.api_mode = 'anthropic_messages'
    monkeypatch.setattr(providers, 'nous_api_mode', lambda model: 'chat_completions' if model == 'old' else None)
    assert _resume_route(dict(node, provider='nous', route_fingerprint=route_fingerprint(child)), parent, home) == {}


def test_resume_route_legacy_checkpoint_resolves_in_profile_and_refuses_missing_credentials(monkeypatch):
    from hermes_constants import get_hermes_home
    from tools import delegate_tool as delegates
    from tools.delegate_tree_resume import _resume_route
    parent = SimpleNamespace(provider='openai-codex', model='gpt-test', api_key='parent-secret')
    node = {'provider': 'antigravity-oauth', 'model': 'gemini-test'}
    route = dict(node, api_key='child-secret', base_url='https://gemini.invalid', api_mode='chat_completions')
    def resolve(config, root):
        assert root is parent and config == node
        return route
    monkeypatch.setattr(delegates, '_resolve_delegation_credentials', resolve)
    home = get_hermes_home()
    options = _resume_route(node, parent, home)
    assert options['override_provider'] == node['provider'] and options['override_api_key'] == 'child-secret'
    assert _resume_route(dict(node, provider=parent.provider), parent, home) == {}
    route.update(api_key=None)
    with unittest.TestCase().assertRaises(ValueError):
        _resume_route(node, parent, home)
    def unavailable(*args):
        raise ValueError('provider detail child-secret')
    monkeypatch.setattr(delegates, '_resolve_delegation_credentials', unavailable)
    with unittest.TestCase().assertRaises(ValueError) as refused:
        _resume_route(node, parent, home)
    assert 'child-secret' not in str(refused.exception)
