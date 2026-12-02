import assert from "node:assert/strict";
import {test} from "node:test";
import type {HcpApprovalResponsePayload} from "@harness-control/protocol";
import {codexApproval, codexPermissionsApproval} from "./codex-approvals.js";
import {NativeInteractions} from "../../native-interactions.js";
import type {HarnessAdapterEvent} from "../types.js";

for (const interactive of [false,true]) test(`native remembered decisions are offered only by their verified interactive owner (${interactive})`,async()=>{
  const events:HarnessAdapterEvent[]=[];
  const owner=new NativeInteractions({session_id:"session",workspace_id:"workspace",provider_instance_id:"codex",driver_kind:"codex",cwd:process.cwd(),
    sandbox_mode:"danger_full_access",approval_policy:"ask",continue_session:false,model_selection:{model:"fixture"},mcp_servers:[],
    ...(interactive?{execution_profile:"interactive"}: {})}, {session_id:"session",turn_id:"root",input:"run"},
    {threadId:"native",turnId:()=>"turn"},event=>events.push(event));
  const pending=codexApproval(owner,{threadId:"native",turnId:"turn",itemId:"command",command:"controlled command",
    availableDecisions:["accept","acceptForSession",{acceptWithExecpolicyAmendment:{execpolicy_amendment:["dangerous-persistent-rule"]}},"cancel"]},"command",new AbortController().signal,interactive,{requestId:"actual-rpc-request"});
  await new Promise(resolve=>setImmediate(resolve));
  const event=events.find(event=>event.event_type==="approval.requested")!;
  assert.deepEqual(event.data.native_request, {source:"native",native_reference:"native",request_reference:"actual-rpc-request",execution_reference:"turn",item_reference:"command"});
  assert.deepEqual(event.data.allowed_decisions,interactive?["accept","accept_for_session","accept_always","cancel"]:["accept","cancel"]);
  assert.deepEqual(event.data.decision_labels,interactive?{accept_always:"Always allow commands that start with `dangerous-persistent-rule`"}:undefined);
  owner.respondApproval({session_id:"session",turn_id:"root",request_id:event.data.request_id as string,action_hash:event.data.action_hash as string,
    actor_id:"user",decision:interactive?"accept_for_session":"accept"});
  assert.deepEqual(await pending,{decision:interactive?"acceptForSession":"accept"});
  owner.close();
});

test("missing native decision advertisement never invents remembered acceptance",async()=>{
  let allowed:unknown;
  const owner=new NativeInteractions({session_id:"session",workspace_id:"workspace",provider_instance_id:"codex",driver_kind:"codex",cwd:process.cwd(),
    sandbox_mode:"danger_full_access",approval_policy:"ask",execution_profile:"interactive",continue_session:false,model_selection:{model:"fixture"},mcp_servers:[]},
    {session_id:"session",turn_id:"root",input:"run"},{threadId:"native",turnId:()=>"turn"},event=>{
      if(event.event_type==="approval.requested"){allowed=event.data.allowed_decisions;owner.respondApproval({session_id:"session",turn_id:"root",actor_id:"user",
        request_id:event.data.request_id as string,action_hash:event.data.action_hash as string,decision:"cancel"});}
    });
  assert.deepEqual(await codexApproval(owner,{threadId:"native",turnId:"turn",itemId:"item"},"command",new AbortController().signal,true),{decision:"cancel"});
  assert.deepEqual(allowed,["accept","decline","cancel"]);owner.close();
});

const interactiveOwner=(events:HarnessAdapterEvent[],profile:"interactive"|"isolated"="interactive")=>new NativeInteractions({session_id:"session",workspace_id:"workspace",
  provider_instance_id:"codex",driver_kind:"codex",cwd:process.cwd(),sandbox_mode:"danger_full_access",approval_policy:"ask",continue_session:false,
  model_selection:{model:"fixture"},mcp_servers:[],execution_profile:profile},{session_id:"session",turn_id:"root",input:"run"},
  {threadId:"native",turnId:()=>"turn"},event=>events.push(event));
const answer=async(owner:NativeInteractions,events:HarnessAdapterEvent[],decision:HcpApprovalResponsePayload["decision"])=>{
  await new Promise(resolve=>setImmediate(resolve));
  const event=events.find(event=>event.event_type==="approval.requested")!;
  owner.respondApproval({session_id:"session",turn_id:"root",request_id:event.data.request_id as string,action_hash:event.data.action_hash as string,actor_id:"user",decision});
  return event;
};

test("a saved exec-policy rule replies with the exact native amendment the agent proposed",async()=>{
  const events:HarnessAdapterEvent[]=[];const owner=interactiveOwner(events);
  const amendment={acceptWithExecpolicyAmendment:{execpolicy_amendment:["npm","test"]}};
  const pending=codexApproval(owner,{threadId:"native",turnId:"turn",itemId:"command",command:"npm test",
    availableDecisions:["accept",amendment,"decline","cancel"]},"command",new AbortController().signal,true);
  await answer(owner,events,"accept_always");
  assert.deepEqual(await pending,{decision:amendment});owner.close();
});

test("network approvals offer the host's allow and block rules",async()=>{
  const allow={applyNetworkPolicyAmendment:{network_policy_amendment:{host:"registry.npmjs.org",action:"allow"}}};
  const deny={applyNetworkPolicyAmendment:{network_policy_amendment:{host:"registry.npmjs.org",action:"deny"}}};
  const events:HarnessAdapterEvent[]=[];const owner=interactiveOwner(events);
  const pending=codexApproval(owner,{threadId:"native",turnId:"turn",itemId:"command",networkApprovalContext:{host:"registry.npmjs.org"},
    availableDecisions:["accept",{acceptWithExecpolicyAmendment:{execpolicy_amendment:["curl"]}},allow,deny,"decline","cancel"]},
    "command",new AbortController().signal,true);
  const event=await answer(owner,events,"decline_always");
  assert.deepEqual(event.data.allowed_decisions,["accept","accept_always","decline","decline_always","cancel"]);
  assert.deepEqual(event.data.decision_labels,{accept_always:"Always allow network access to registry.npmjs.org",
    decline_always:"Always block network access to registry.npmjs.org"});
  assert.deepEqual(await pending,{decision:deny});owner.close();
});

test("an isolated profile never offers a decision that outlives the request",async()=>{
  const events:HarnessAdapterEvent[]=[];const owner=interactiveOwner(events,"isolated");
  const pending=codexApproval(owner,{threadId:"native",turnId:"turn",itemId:"command",
    availableDecisions:["accept","acceptForSession",{acceptWithExecpolicyAmendment:{execpolicy_amendment:["ls"]}},"decline"]},"command",new AbortController().signal,true);
  const event=await answer(owner,events,"accept");
  assert.deepEqual(event.data.allowed_decisions,["accept","decline"]);assert.equal(event.data.decision_labels,undefined);
  assert.deepEqual(await pending,{decision:"accept"});owner.close();
});

test("permission grants can be remembered for the native session",async()=>{
  const events:HarnessAdapterEvent[]=[];const owner=interactiveOwner(events);
  const permissions={network:{enabled:true}};
  const pending=codexPermissionsApproval(owner,{threadId:"native",turnId:"turn",itemId:"grant",permissions},new AbortController().signal,true);
  const event=await answer(owner,events,"accept_for_session");
  assert.deepEqual(event.data.allowed_decisions,["accept","accept_for_session","decline","cancel"]);
  assert.deepEqual(await pending,{permissions,scope:"session"});owner.close();
});

test("review details show what the agent wants to run, without Codex's transport fields", async () => {
  const events: HarnessAdapterEvent[] = [];
  const owner = new NativeInteractions({session_id: "session", workspace_id: "workspace", provider_instance_id: "codex", driver_kind: "codex", cwd: process.cwd(),
    sandbox_mode: "read_only", approval_policy: "ask", continue_session: false, model_selection: {model: "fixture"}, mcp_servers: []},
    {session_id: "session", turn_id: "root", input: "run"}, {threadId: "native", turnId: () => "turn"}, event => events.push(event));
  // The fields a Codex 0.172 command approval carries.
  const pending = codexApproval(owner, {availableDecisions: ["accept", "cancel"], kind: "command", threadId: "native", turnId: "turn", itemId: "exec-1",
    startedAtMs: 1, environmentId: "local", command: "/bin/zsh -lc \"rg --files\"", cwd: "/repo",
    commandActions: [{type: "listFiles", command: "rg --files", path: "repo"}], proposedExecpolicyAmendment: ["rg", "--files"]},
    "command", new AbortController().signal, false, {requestId: "rpc-1"});
  await new Promise(resolve => setImmediate(resolve));
  const event = events.find(event => event.event_type === "approval.requested")!;
  assert.deepEqual(event.data.display_details, {command: "/bin/zsh -lc \"rg --files\"", cwd: "/repo"});
  owner.respondApproval({session_id: "session", turn_id: "root", request_id: event.data.request_id as string, action_hash: event.data.action_hash as string,
    actor_id: "user", decision: "cancel"});
  assert.deepEqual(await pending, {decision: "cancel"});
  owner.close();
});
