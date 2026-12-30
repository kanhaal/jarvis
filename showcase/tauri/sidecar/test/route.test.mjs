// Hybrid models: which kind of job a request is, and which model it should run on (route.mjs). Run: npm test
import assert from 'node:assert/strict';
import { autoCrewModels, findModelByName, findModelMention, hybridOn, isChitchat, isComplexTurn, isSimpleTurn, jobKinds, kindOfTool, modelTier, parseSpec, pickAgentRoute, pickAutoRoute, pickHeavy } from '../route.mjs';

const no = () => false; // the agent check: not under test here
const kinds = (t) => jobKinds(t, { agentCheck: no });

// Computer use
assert.deepEqual(kinds('Click the blue button in the toolbar'), ['computer']);
assert.deepEqual(kinds('can you open the Slack app and read my messages'), ['computer']);
assert.deepEqual(kinds("what's on my screen right now?"), ['computer']);
assert.deepEqual(kinds('type my address into the form'), ['computer']);

// Code, files and commands
assert.deepEqual(kinds('fix the bug in my login function'), ['code']);
assert.deepEqual(kinds('write a python script that renames these'), ['code']);
assert.deepEqual(kinds('run the tests please'), ['code']);
assert.deepEqual(kinds('git push my changes'), ['code']);
assert.deepEqual(kinds('tidy up the files in my downloads folder'), ['code']);

// Drawing and web
assert.deepEqual(kinds('draw a diagram of how DNS works'), ['draw']);
assert.deepEqual(kinds('what is the latest news about the election'), ['web']);
assert.deepEqual(kinds('search the web for dentist chairs'), ['web']);

// A request can be several kinds; computer use is listed first
assert.deepEqual(kinds('open the Figma app and draw a flowchart of the checkout'), ['computer', 'draw']);

// Ordinary chat is none, so it stays on the default model
for (const t of ['how are you today?', 'tell me a joke', "what's the capital of France", 'remind me to call mum at 5', 'thanks!', 'ok', '(Reminder: stand up)', '', null]) {
  assert.deepEqual(kinds(t), [], String(t));
}
assert.ok(isChitchat('Thanks.') && isChitchat('yes') && !isChitchat('yes, then run the tests'));

// Background agents use wantsAgent (agents.mjs)
assert.equal(jobKinds('send an agent to research dentist chairs')[0], 'agents');
assert.ok(jobKinds('send an agent to tidy my desktop').includes('agents'));
assert.ok(!jobKinds('what is an agent?').includes('agents'));

// Tools that mean a job is under way
assert.equal(kindOfTool('run_command'), 'code');
assert.equal(kindOfTool('file_ops'), 'code');
assert.equal(kindOfTool('act_in_app'), 'computer');
assert.equal(kindOfTool('clipboard'), 'computer');
assert.equal(kindOfTool('web_search'), 'web');
assert.equal(kindOfTool('remember_commitment'), null);
assert.deepEqual(kinds('play this puzzle game for me'), ['computer']);
assert.deepEqual(kinds('open WhatsApp'), ['computer']);
assert.deepEqual(kinds('launch Steam'), ['computer']);

// 'provider:model' specs (model ids may hold colons)
assert.deepEqual(parseSpec('anthropic:claude-opus-5-5'), { provider: 'anthropic', model: 'claude-opus-5-5', spec: 'anthropic:claude-opus-5-5' });
assert.equal(parseSpec('local:ollama:qwen3-vl:8b').provider, 'local');
assert.equal(parseSpec('local:ollama:qwen3-vl:8b').model, 'ollama:qwen3-vl:8b');
for (const bad of ['', ':x', 'x:', 'nocolon', null, undefined]) assert.equal(parseSpec(bad), null, String(bad));

// Picking: the first kind that has a runnable model set
const heavy = { computer: 'anthropic:claude-opus-5-5', code: 'openai:gpt-6.1-sol', web: '', draw: 'gemini:gone' };
const can = (p, m) => !(p === 'gemini');
assert.equal(pickHeavy(['code', 'computer'], heavy, can).kind, 'code'); // the order given decides
assert.equal(pickHeavy(['computer'], heavy, can).model, 'claude-opus-5-5');
assert.equal(pickHeavy(['web'], heavy, can), null); // no model set
assert.equal(pickHeavy(['draw'], heavy, can), null); // not runnable (signed out, key removed)
assert.equal(pickHeavy([], heavy, can), null);
assert.equal(hybridOn(heavy), true);
assert.equal(hybridOn({ code: '', web: '' }), false);
assert.equal(hybridOn(undefined), false);


// Naming a model in their own words: any kind of work, only models that can run
{
  const cands = [
    { provider: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
    { provider: 'anthropic', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
    { provider: 'openai', id: 'gpt-6-luna', name: 'GPT-6 Luna' },
    { provider: 'openai', id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' },
    { provider: 'openai', id: 'gpt-6.1-sol-fast', name: 'GPT-6.1 Sol Fast' },
    { provider: 'gemini', id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { provider: 'gemini', id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview' },
  ];
  const defaults = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-6.1-sol', gemini: 'gemini-3.8-flash' };
  const pick = (t) => findModelMention(t, cands, defaults)?.spec ?? null;
  assert.equal(pick('hand this off to Opus please'), 'anthropic:claude-opus-5-5');
  assert.equal(pick('use haiku for this one'), 'anthropic:claude-haiku-5-5');
  assert.equal(pick('ask Luna to plan my week'), 'openai:gpt-6-luna');
  assert.equal(pick('can you do the taxes summary with gemini'), 'gemini:gemini-3.8-flash', 'a platform alone: its default');
  assert.equal(pick('let claude handle it'), 'anthropic:claude-sonnet-5-5', 'default of the platform');
  assert.equal(pick('switch to Sol'), 'openai:gpt-6.1-sol', 'the plain one, not the fast variant');
  assert.equal(pick('give this to gemini 3.1 pro preview'), 'gemini:gemini-3.1-pro-preview', 'a full name wins');
  assert.equal(pick('hand it over to Claude Opus 5.5 and keep it short'), 'anthropic:claude-opus-5-5');
  // Not a hand-over, or not the model
  for (const t of ['what is Opus?', 'is haiku better than sonnet', 'write a haiku about spring', 'use the Gemini API in my script', 'use claude code to fix it', 'tell me about luna', '(Reminder: use opus)', '']) {
    assert.equal(pick(t), null, t);
  }
  // A model they can't run is never picked
  assert.equal(findModelMention('use grok for this', cands, defaults), null);
  assert.equal(findModelMention('use opus', [], defaults), null);
  // By name, for send_agent's model argument
  const by = (n) => findModelByName(n, cands, defaults)?.spec ?? null;
  assert.equal(by('opus'), 'anthropic:claude-opus-5-5');
  assert.equal(by('Gemini'), 'gemini:gemini-3.8-flash');
  assert.equal(by('openai:gpt-6-luna'), 'openai:gpt-6-luna');
  assert.equal(by('Claude Haiku 5.5'), 'anthropic:claude-haiku-5-5');
  assert.equal(by('grok'), null);
  assert.equal(by(''), null);
}

// Automatic same-provider smart tier routing
{
  assert.equal(modelTier('gemini-3.8-flash', 'Gemini 3.8 Flash'), 'fast');
  assert.equal(modelTier('claude-haiku-5-5', 'Claude Haiku 5.5'), 'fast');
  assert.equal(modelTier('gpt-6.1-sol-fast', 'GPT-6.1 Sol Fast'), 'fast');
  assert.equal(modelTier('gemini-3.1-pro-preview', 'Gemini 3.1 Pro Preview'), 'frontier');
  assert.equal(modelTier('claude-sonnet-5-5', 'Claude Sonnet 5.5'), 'frontier');
  assert.equal(modelTier('claude-opus-5-5', 'Claude Opus 5.5'), 'frontier');
  assert.equal(modelTier('gpt-5.2', 'GPT-5.2'), 'frontier');
  assert.equal(modelTier('custom-model', 'Custom Model'), 'standard');

  assert.equal(isSimpleTurn('open Spotify'), true);
  assert.equal(isSimpleTurn('thanks!'), true);
  assert.equal(isSimpleTurn('fix the bug in my login function'), false);
  assert.equal(isSimpleTurn('design a system for distributed locking'), false);
  assert.equal(isSimpleTurn('(Reminder: stand up)'), false);
  assert.equal(isComplexTurn('fix the bug in my login function'), true);
  assert.equal(isComplexTurn('```js\nconst x = 1;\n```'), true);
  assert.equal(isComplexTurn('open Spotify'), false);

  const cands = [
    { provider: 'gemini', id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { provider: 'gemini', id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview' },
    { provider: 'anthropic', id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
    { provider: 'anthropic', id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
    { provider: 'anthropic', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
  ];
  assert.equal(
    pickAutoRoute('refactor this authentication module and write tests', {
      current: { provider: 'gemini', model: 'gemini-3.8-flash' },
      candidates: cands,
    })?.spec,
    'gemini:gemini-3.1-pro-preview',
    'auto-promotes Flash -> Pro on coding task',
  );
  assert.equal(
    pickAutoRoute('debug the race condition in the worker loop', {
      current: { provider: 'anthropic', model: 'claude-haiku-5-5' },
      candidates: cands,
    })?.spec,
    'anthropic:claude-sonnet-5-5',
    'auto-promotes Haiku -> Sonnet (balanced frontier) over Opus',
  );
  assert.equal(
    pickAutoRoute('turn down the volume', {
      current: { provider: 'anthropic', model: 'claude-opus-5-5' },
      candidates: cands,
    })?.spec,
    'anthropic:claude-haiku-5-5',
    'auto-routes Opus -> Haiku on simple command',
  );
  assert.equal(
    pickAutoRoute('what time is it', {
      current: { provider: 'gemini', model: 'gemini-3.1-pro-preview' },
      candidates: cands,
    })?.spec,
    'gemini:gemini-3.8-flash',
    'auto-routes Pro -> Flash on simple lookup',
  );
  assert.equal(
    pickAutoRoute('turn down the volume', {
      current: { provider: 'openai', model: 'gpt-5.2' },
      candidates: cands,
    }),
    null,
    'never crosses providers',
  );
  assert.equal(
    pickAutoRoute('turn down the volume', {
      current: { provider: 'anthropic', model: 'claude-opus-5-5' },
      candidates: cands,
      enabled: false,
    }),
    null,
    'respects enabled: false',
  );
  assert.equal(
    pickAutoRoute('turn down the volume', {
      current: { provider: 'anthropic', model: 'claude-opus-5-5' },
      candidates: [{ provider: 'anthropic', id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }],
    }),
    null,
    'returns null when no sibling tier exists',
  );

  // autoCrewModels & pickAgentRoute: zero-config role-based agent routing.
  assert.deepEqual(
    autoCrewModels({ current: { provider: 'gemini', model: 'gemini-3.1-pro-preview' }, candidates: cands }),
    { current: 'gemini:gemini-3.1-pro-preview', fast: 'gemini:gemini-3.8-flash', frontier: 'gemini:gemini-3.1-pro-preview' },
  );
  assert.equal(autoCrewModels({ current: null, candidates: cands }), null);
  assert.equal(
    pickAgentRoute('operator', 'Add cards in Studio', { current: { provider: 'gemini', model: 'gemini-3.1-pro-preview' }, candidates: cands })?.spec,
    'gemini:gemini-3.8-flash',
    'operator routes to fast model',
  );
  assert.equal(
    pickAgentRoute('operator', 'Add cards in Studio', { current: { provider: 'gemini', model: 'gemini-3.1-pro-preview' }, candidates: cands })?.slot,
    'auto_fast',
  );
  assert.equal(
    pickAgentRoute('organizer', 'Sort my Downloads', { current: { provider: 'anthropic', model: 'claude-opus-5-5' }, candidates: cands })?.spec,
    'anthropic:claude-haiku-5-5',
    'organizer routes to fast model',
  );
  assert.equal(
    pickAgentRoute('researcher', 'latest Node 22 release date', { current: { provider: 'anthropic', model: 'claude-opus-5-5' }, candidates: cands })?.spec,
    'anthropic:claude-haiku-5-5',
    'simple researcher routes to fast model',
  );
  assert.equal(
    pickAgentRoute('researcher', 'debug and analyze the distributed database architecture across three cloud regions and compare trade-offs with full code benchmarks', { current: { provider: 'anthropic', model: 'claude-haiku-5-5' }, candidates: cands })?.spec,
    'anthropic:claude-sonnet-5-5',
    'complex researcher routes to frontier model',
  );
  assert.equal(
    pickAgentRoute('maker', 'Build a small page', { current: { provider: 'gemini', model: 'gemini-3.8-flash' }, candidates: cands })?.spec,
    'gemini:gemini-3.1-pro-preview',
    'maker always prefers frontier model',
  );
  assert.equal(
    pickAgentRoute('maker', 'Build a page', { current: { provider: 'gemini', model: 'gemini-3.8-flash' }, candidates: cands, enabled: false }),
    null,
  );
  assert.equal(modelTier('gpt-6-luna', 'GPT-6 Luna'), 'fast', 'gpt-6-luna is classified as fast tier');
  assert.equal(isSimpleTurn('search the web for 2026 benchmarks'), false, 'web research stays on frontier');
  assert.equal(isSimpleTurn('click publish and fill the form on my screen'), false, 'interactive UI stays on frontier');
  assert.equal(isSimpleTurn('Explain why Rust outperforms JS on CPU tasks'), false, 'expanded COMPLEX_PROMPT_RE stays on frontier');
  assert.equal(isSimpleTurn('कृपया मेरे प्रोजेक्ट में इस बग का विश्लेषण करें और चरण दर चरण समाधान बताएं और कोड भी जांचें'), false, 'long non-English prompt stays on frontier');
  assert.equal(isSimpleTurn('open Spotify'), true, 'simple app launch stays fast');
}

console.log('route tests: passed');
