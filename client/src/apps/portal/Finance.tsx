import { useState } from "react";
import { get, post, errText } from "../../api/client";
import { usePortal } from "./context";
import { useAsync } from "../../hooks";
import { useToast } from "../../components/toast";
import { Button, AsyncButton, Loading } from "../../components/ui";
import { toNairobiInput } from "../../lib/format";
import { download } from "../../components/charts";

type Stay={id:string;number:string;resident:string|null;status:string;billing_mode:string|null;billing_amount:number;term:string|null;term_id:string|null;rate_kes:number|null};
type Invoice={id:string;description:string;status:string;amount:number;received:number;category:string};
type Entry={id:string;kind:string;amount:number;reference:string;method:string;stay_id:string;invoice_id:string|null;reason:string;created_at:string};
type Account={stay:Stay;invoices:Invoice[];entries:Entry[];held:number;nights:number};
type Report={entries:Entry[];totals:Record<string,number>;pending:{id:string;invoice_id:string;provider:string}[];closed:null|{created_by:string;summary:{totals:Record<string,number>;cash:number;difference:number;note:string}}};
const money=(v:number)=>"KES "+Number(v).toLocaleString("en-KE",{maximumFractionDigits:2});
const field="mt-1 w-full rounded-lg border border-edge/20 bg-panel p-2 text-sm text-fg";
const box="space-y-3 rounded-xl border border-edge/15 p-3 text-sm";
const labels:Record<string,string>={receipt:"Payment received",refund:"Invoice refund",deposit:"Deposit received",return:"Deposit returned"};
const manager=(role:string)=>role==="admin"||role==="manager";
const amountDue=(i:Invoice)=>["pending","failed"].includes(i.status)?Number(i.amount)-Number(i.received):0;

function Entries({rows}:{rows:Entry[]}) {
  return <div className="max-h-64 overflow-auto">
    {!rows.length && <p>No recorded movements.</p>}
    {rows.map(e=><div key={e.id} className="border-t border-edge/10 py-2">
      <b>{labels[e.kind]} · {money(e.amount)}</b> · {e.method} · {e.reference}
      <div className="break-all text-xs text-mute">{toNairobiInput(new Date(e.created_at)).replace("T"," ")} EAT · {e.invoice_id||e.stay_id} · {e.reason}</div>
    </div>)}
  </div>;
}

function Billing({account,save}:{account:Account;save:(data:object)=>Promise<boolean>}) {
  const {stay:s,nights,invoices}=account;
  const [mode,setMode]=useState("nightly");
  const [fee,setFee]=useState("");
  const [confirm,setConfirm]=useState(false);
  const enabled=!!s.billing_mode;
  const amount=mode==="semester"?Number(fee):Number(s.rate_kes);
  const count=mode==="semester"?1:nights;
  if(s.status!=="in_house")return null;
  if(!enabled && invoices.some(i=>i.category==="room_charge"&&i.status!=="void"))
    return <p>Accommodation already invoiced. Automatic billing is unavailable for this stay.</p>;
  return <details className={box}>
    <summary className="cursor-pointer font-semibold">{enabled?"Automatic "+s.billing_mode+" billing · "+money(s.billing_amount):"Set up automatic billing"}</summary>
    {enabled?<p>Stopping future charges keeps existing invoices. This stay will continue under manual billing.</p>:<>
      <label>Billing schedule<select aria-label="Billing schedule" className={field} value={mode} onChange={e=>{setMode(e.target.value);setConfirm(false);}}>
        <option value="nightly">Nightly · booked rate</option>
        {s.term_id && <option value="semester">Semester · {s.term}</option>}
      </select></label>
      {mode==="semester"?<><label>Semester fee in KES<input className={field} value={fee} type="number" min="1" onChange={e=>{setFee(e.target.value);setConfirm(false);}}/></label>
        <p>The full fee posts now and again on each continuous semester renewal.</p></>:
        <p>Bill completed Nairobi nights since check-in, with a one-night minimum. Additional completed nights post after midnight until scheduled departure.</p>}
      <p className="font-semibold">Post now · {count} × {money(amount)} = {money(amount*count)}</p>
    </>}
    <label className="block"><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> I reviewed this change</label>
    <AsyncButton disabled={!confirm||(!enabled && (!count||!Number.isInteger(amount)||amount<=0))} onClick={async()=>{
      if(await save({kind:"plan",mode:enabled?"manual":mode,amount,nights,termId:s.term_id}))setConfirm(false);
    }}>{enabled?"Stop automatic billing":"Activate and post"}</AsyncButton>
  </details>;
}

function Movement({account,save}:{account:Account;save:(data:object)=>Promise<boolean>}) {
  const {me}=usePortal();
  const [kind,setKind]=useState("receipt");
  const [invoiceId,setInvoice]=useState("");
  const [method,setMethod]=useState("cash");
  const [amount,setAmount]=useState("");
  const [reference,setReference]=useState("");
  const [reason,setReason]=useState("");
  const needsInvoice=kind==="receipt"||kind==="refund";
  const options=account.invoices.filter(i=>kind==="receipt"?amountDue(i)>0:i.status==="paid");
  const outgoing=kind==="return"||kind==="refund";
  return <details className={box}>
    <summary className="cursor-pointer font-semibold">Record a payment, deposit or return</summary>
    <p>Only record completed transactions. This form does not move money. Refunds reduce net receipts and leave the invoice settled.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <label>Transaction<select aria-label="Transaction" className={field} value={kind} onChange={e=>{setKind(e.target.value);setInvoice("");setAmount("");}}>
        {Object.keys(labels).filter(k=>!(["return","refund"].includes(k)&&!manager(me.role)) && (k!=="deposit"||account.stay.status==="in_house")).map(k=><option value={k} key={k}>{labels[k]}</option>)}
      </select></label>
      <label>Method<select className={field} value={method} onChange={e=>setMethod(e.target.value)}><option value="cash">Cash</option><option value="bank">Bank</option></select></label>
      {needsInvoice && <label className="sm:col-span-2">Invoice<select aria-label="Invoice" className={field} value={invoiceId} onChange={e=>setInvoice(e.target.value)}>
        <option value="">Choose an invoice</option>{options.map(i=><option key={i.id} value={i.id}>{i.description} · {money(outgoing?i.amount:amountDue(i))} · {i.id}</option>)}
      </select></label>}
      <label>Amount in KES<input className={field} value={amount} onChange={e=>setAmount(e.target.value)} type="number" min="0.01" step="0.01"/></label>
      <label>Unique receipt or bank reference<input className={field} maxLength={80} value={reference} onChange={e=>setReference(e.target.value)}/></label>
      <label className="sm:col-span-2">Reason or supporting details<input className={field} maxLength={250} value={reason} onChange={e=>setReason(e.target.value)}/></label>
    </div>
    <AsyncButton disabled={!(+amount>0)||reference.trim().length<2||reason.trim().length<3||(needsInvoice&&!options.some(i=>i.id===invoiceId))} onClick={async()=>{
      if(await save({kind,method,invoiceId,amount:+amount,reference,reason})){setAmount("");setReference("");setReason("");setInvoice("");}
    }}>Record {labels[kind].toLowerCase()}</AsyncButton>
  </details>;
}

function Statement({id,url,refresh}:{id:string;url:string;refresh:()=>void}){
  const {pid,can,me}=usePortal();
  const toast=useToast();
  const account=useAsync(()=>get<Account>(url+"?stay="+encodeURIComponent(id)),[url,id],{refreshOnFocus:true,live:e=>e.type==="room"&&e.propertyId===pid});
  if(account.error)return <p role="alert">{errText(account.error)}</p>;
  const a=account.data;
  if(!a)return <Loading/>;
  const save=async(data:object)=>{
    try{await post(url,{...data,stayId:id});toast("Stay account updated");refresh();return true;}
    catch(e){toast(errText(e),true);return false;}
    finally{account.reload();}
  };
  return <div className="min-w-0 space-y-3 text-sm">
    <div className={box}>
      <b>{a.stay.number} · {a.stay.resident||"Unnamed stay"}</b> · {a.stay.status.replace("_"," ")}
      <p className="break-all text-xs text-mute">{id}</p>
      <div className="flex flex-wrap gap-4 font-semibold"><span>Outstanding · {money(a.invoices.reduce((v,i)=>v+amountDue(i),0))}</span><span>Deposit held · {money(a.held)}</span></div>
    </div>
    {can("payments.invoice") && <>
      {manager(me.role) && <Billing key={[a.stay.billing_mode,a.nights,a.stay.term_id].join("/")} account={a} save={save}/>}
      <Movement account={a} save={save}/>
    </>}
    <div className={box}><b>Invoices</b><div className="max-h-60 overflow-auto">{a.invoices.map(i=><p className="mb-2" key={i.id}>{i.description} · {money(i.amount)} · {i.status} · due {money(amountDue(i))}<br/><small>{i.id}</small></p>)}</div></div>
    <div className={box}><b>Transaction history</b><Entries rows={a.entries}/></div>
  </div>;
}

function DayReport({url,day}:{url:string;day:string}){
  const {me,can}=usePortal();
  const toast=useToast();
  const [cash,setCash]=useState("");
  const [note,setNote]=useState("");
  const report=useAsync(()=>get<Report>(url+"/day?day="+day),[url,day],{refreshOnFocus:true});
  if(report.error)return <p role="alert">{errText(report.error)}</p>;
  const data=report.data;
  if(!data)return <Loading/>;
  const {entries,closed,pending}=data;
  const totals=closed?.summary.totals??data.totals;
  return <div className={box}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <b>Stay transactions · Nairobi · {day}</b>
      <Button size="sm" variant="ghost" onClick={()=>report.reload()}>Refresh totals</Button>
      <Button size="sm" variant="ghost" onClick={()=>download("stay-reconciliation-"+day+".csv",[
        ["Time EAT","Stay","Invoice","Kind","Method","Reference","KES","Notes"],
        ...entries.map(e=>[toNairobiInput(new Date(e.created_at)),e.stay_id,e.invoice_id,e.kind,e.method,e.reference,e.amount,e.reason])
      ])}>Export CSV</Button>
    </div>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">{Object.entries(totals).map(([k,v])=>
      <div className="rounded-lg bg-panel p-3" key={k}><div className="capitalize text-mute">{k}</div><b>{money(v)}</b></div>)}</div>
    <p>Cash, bank and mobile show net movements including deposits and returns. Simulated receipts are separate. Compare references with external statements before closing.</p>
    {closed?<p>Closed by {closed.created_by} · verified cash {money(closed.summary.cash)} · variance {money(closed.summary.difference)} {closed.summary.note}</p>:
      manager(me.role)&&can("payments.invoice")&&day<toNairobiInput(new Date()).slice(0,10)&&
      <details><summary className="cursor-pointer font-semibold">Close this day</summary>
        <label>Verified net cash in KES<input className={field} type="number" step="0.01" value={cash} onChange={e=>setCash(e.target.value)}/></label>
        <label>Explain any discrepancy<input className={field} value={note} maxLength={250} onChange={e=>setNote(e.target.value)}/></label>
        <p>Variance {money(+cash-totals.cash)} · The closing snapshot cannot be replaced.</p>
        <AsyncButton disabled={!cash||(+cash!==totals.cash && note.trim().length<3)} onClick={async()=>{
          try{await post(url+"/day",{day,cash:+cash,note});report.reload();toast("Day closed");}catch(e){toast(errText(e),true);}
        }}>Confirm day close</AsyncButton>
      </details>}
    {!!pending.length && <details><summary>Currently awaiting provider confirmation · all days ({pending.length})</summary>
      {pending.map(p=><p key={p.id}>{p.provider} · {p.invoice_id} · {p.id}</p>)}</details>}
    <Entries rows={entries}/>
  </div>;
}

export function Finance({refresh}:{refresh:()=>void}){
  const {pid}=usePortal();
  const url="/v1/properties/"+pid+"/finance";
  const [q,setQ]=useState("");
  const [id,setId]=useState("");
  const [daily,setDaily]=useState(false);
  const today=toNairobiInput(new Date()).slice(0,10);
  const [day,setDay]=useState(today);
  const list=useAsync(()=>get<{rows:Stay[]}>(url+"?q="+encodeURIComponent(q)),[url,q],{refreshOnFocus:true});
  return <div className="mt-3 space-y-3 border-t border-edge/15 pt-3 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant={daily?"ghost":"primary"} onClick={()=>setDaily(false)}>Stay accounts</Button>
      <Button size="sm" variant={daily?"primary":"ghost"} onClick={()=>setDaily(true)}>Reconciliation & closing</Button>
      {daily && <input aria-label="Business date" className={field+" max-w-48"} type="date" max={today} value={day} onChange={e=>setDay(e.target.value)}/>}
    </div>
    {daily?(day && <DayReport key={day} url={url} day={day}/>):<div className="grid gap-4 lg:grid-cols-[minmax(16rem,1fr)_2fr]">
      <div className="min-w-0 space-y-2">
        <input aria-label="Find stay account" className={field} placeholder="Room, resident or stay ID" maxLength={100} value={q} onChange={e=>{setQ(e.target.value);setId("");}}/>
        <p className="text-xs text-mute">Up to 60 latest matches, including departures</p>
        {list.error!=null && <p role="alert">{errText(list.error)}</p>}
        <div className="max-h-96 overflow-auto">{list.data?.rows.map(s=><button key={s.id} aria-pressed={id===s.id} onClick={()=>setId(s.id)} className="block w-full rounded-lg p-2 text-left hover:bg-panel aria-pressed:bg-aqua/10">
          <b>{s.number} · {s.resident||"Unnamed stay"}</b> · {s.status.replace("_"," ")}<br/><small>{s.id}</small>
        </button>)}</div>
      </div>
      {id?<Statement key={id} id={id} url={url} refresh={()=>{refresh();list.reload();}}/>:<p className={box}>Choose a stay to review charges, collect payments or manage deposits.</p>}
    </div>}
  </div>;
}
