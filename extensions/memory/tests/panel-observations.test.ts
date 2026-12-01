import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MemoryState, type Client } from "../state.ts";
import { MemoryClientError } from "../client.ts";
import type { ObjectValue } from "../protocol.ts";
import type { MemoryMark } from "../../panel-observations.ts";

const id="550e8400-e29b-41d4-a716-446655440001", cwd=tmpdir();
function fixture() {
  let revision=1,afterWrite=false;const marks:MemoryMark[]=[],calls:string[]=[];
  const opts={confirm:true,unchanged:false,uncertain:false,drift:false};
  const client:Client={async call(operation){
    calls.push(operation); let result:ObjectValue;
    if (operation==="resolve") {
      if (afterWrite && !opts.confirm) {afterWrite=false;throw new MemoryClientError("UNAVAILABLE");}
      result={status:"found",binding:{memory_id:id},memory:{status:"found",memory_id:id,revision,accepted_markdown:"not for the Panel"}};
    } else {
      if (opts.uncertain) throw new MemoryClientError("DEADLINE",true,true);
      afterWrite=true;if (!opts.unchanged) revision++;
      result={status:opts.unchanged?"unchanged":"saved",memory_id:id,revision};
    }
    return {protocol_version:1,operation,request_id:id,result};
  },cancel(){},async close(){}};
  const state=new MemoryState(cwd,{boundary:cwd,vault:cwd,executable:join(cwd,"fixture")},
    {read:()=>true,write:()=>true,scopeUnchanged:()=>!opts.drift},client,{uncertain:false},undefined,m=>marks.push(m));
  state.human();return {state,opts,marks,calls};
}
test("The Panel observes only scalars after a complete read or final receipt; silent views, unchanged and scope drift do not certify a write+read",async()=>{
  for (const [opts,expected] of [[{},"verified"],[{confirm:false},"saved"],[{drift:true},"saved"],[{unchanged:true},"read"],[{unchanged:true,confirm:false},"unknown"]] as const) {
    const f=fixture();Object.assign(f.opts,opts); assert.deepEqual(f.marks,[]);await f.state.read();f.state.view();
    const r=await f.state.save({reason:"Fixture",body:"state"});assert.deepEqual(f.marks,["read",expected]);
    assert.deepEqual(f.calls,opts && "drift" in opts?["resolve","resolve","update"]:["resolve","resolve","update","resolve"]);
    if ("drift" in opts) {assert.equal(r.scope_changed,true);assert.equal(r.read_back,"unavailable");}
  }
});
test("Only a submitted unconfirmed publication marks uncertainty; a blocked second save or automatic lookup cannot upgrade it",async()=>{
  const f=fixture();await f.state.read();f.opts.uncertain=true;
  await assert.rejects(f.state.save({reason:"Fixture",body:"first"}),MemoryClientError);await f.state.read();
  await assert.rejects(f.state.save({reason:"Fixture",body:"second"}));assert.deepEqual(f.marks,["read","uncertain"]);
  assert.equal(f.calls.filter(op=>op==="update").length,1);
  await f.state.read(undefined,true);assert.deepEqual(f.marks,["read","uncertain","read"]);
});
