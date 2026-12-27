// Replay a Genie conversation without an LLM: npx tsx eval/chat.ts '{"city":"Chennai","diet":"nonveg","allergens":[],"budget":500}' "butter chicken" "non veg"
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/http/app.js";
import { TwiggyService } from "../src/domain/service.js";
import { Store } from "../src/domain/store.js";
import { ProviderUnavailable } from "../src/genie/planner.js";
process.env.DISABLE_RATE_LIMIT="true";
const svc=new TwiggyService(Store.fromDataset(),{now:()=>Date.parse(process.env.CLOCK ?? "2026-12-21T07:30:00Z")});
const server=createApp(svc,async()=>{throw new ProviderUnavailable("x")}).listen(0,"127.0.0.1"); await once(server,"listening");
const url="http://127.0.0.1:"+(server.address() as AddressInfo).port+"/api/genie/";
const profile=JSON.parse(process.argv[2]); const turns=process.argv.slice(3);
const r=await fetch(url+"session",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(profile)});
const cookie=r.headers.get("set-cookie")!.split(";")[0];
for(const text of turns){ const s=await (await fetch(url+"turn",{method:"POST",headers:{"content-type":"application/json",cookie},body:JSON.stringify({text})})).json();
  const shown=(s.restaurants??[]).flatMap((x:any)=>x.top_matches.map((d:any)=>`${d.name}[${d.veg_type}]@${x.name}`));
  console.log("> "+text+"\n  "+s.history.at(-1).text+(s.error?"  ERR "+s.error:"")+"\n  cards: "+shown.slice(0,6).join(", ")+(shown.length>6?" …+"+(shown.length-6):""));}
server.closeAllConnections(); server.close();
