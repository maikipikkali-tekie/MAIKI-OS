// "Act now, sync later" for technicians in basements and plant rooms with no signal.
// Persist pending writes per account on secure origins. Cache reads only for the tab.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errText, get, getToken, isApiError } from "../../api/client";
import { useToast } from "../../components/toast";
import { loadJson, saveJson } from "../../lib/storage";

// A single writer across tabs prevents one action being sent twice on reconnect.
function storageFor(owner:string) {
  const key="maiki.outbox."+owner;
  const persistent=!!navigator.locks;
  let tail=Promise.resolve();
  const storage=()=>persistent?localStorage:sessionStorage;
  const read=():OutboxItem[]=>JSON.parse(storage().getItem(key)||"[]");
  function write(items:OutboxItem[]){
    storage().setItem(key,JSON.stringify(items));
  }
  function lock<T>(fn:()=>Promise<T>):Promise<T>{
    if(persistent)return navigator.locks.request(key,fn);
    const next=tail.then(fn);
    tail=next.then(()=>undefined,()=>undefined);
    return next;
  }
  function migrate(){
    if(!persistent)return;
    const legacy=loadJson<OutboxItem[]>(key,[]);
    if(!legacy.length)return;
    const q=read();
    for(const item of legacy){
      if(!q.some(existing=>existing.at===item.at&&existing.path===item.path)){
        q.push({...item,problem:loadJson(key+".problem","")});
      }
    }
    write(q);
    sessionStorage.removeItem(key);
    sessionStorage.removeItem(key+".problem");
  }
  return {key,read,write,lock,migrate,persistent};
}

interface OutboxItem {
  problem?:string;
  label: string;
  method: "POST";
  path: string;
  body: unknown;
  at: number;
}

export type ActResult = "ok" | "queued" | "failed";

export interface Outbox {
  /** Actions waiting to be sent. */
  count: number;
  problem: string;
  retry: () => void;
  discard: () => void;
  /** The last request found no connection. */
  offline: boolean;
  act: (label: string, path: string, body: unknown) => Promise<ActResult>;
  flush: () => Promise<void>;
  cached: <T>(key: string, path: string) => Promise<T>;
}

export function useOutbox(onFlushed: () => void, owner:string): Outbox {
  const store=useMemo(()=>storageFor(owner),[owner]);
  const CACHE="maiki.cache."+owner;
  const toast=useToast();
  const [count,setCount]=useState(0);
  const [problem,report]=useState("");
  const [reviewing,setReviewing]=useState("");
  const [offline,setOffline]=useState(false);
  const onFlushedRef=useRef(onFlushed);
  onFlushedRef.current=onFlushed;
  const display=useCallback((q:OutboxItem[])=>{
    setCount(q.length);
    report(q[0]?.problem||"");
    setReviewing(q[0]?JSON.stringify([q[0].at,q[0].path,q[0].label]):"");
  },[]);
  const save=useCallback((q:OutboxItem[])=>{store.write(q);display(q);},[store,display]);
  const error=useCallback(()=>toast("Device storage unavailable. Check the job before sending again.",true),[toast]);

  const act=useCallback(async(label:string,path:string,body:unknown):Promise<ActResult>=>{
    const token=getToken();
    try{
      return await store.lock<ActResult>(async()=>{
        if(!token||token!==getToken())return "failed";
        store.migrate();
        const q=store.read();
        if(!q.length){
          try{
            await api("POST",path,body);
            toast(label);
            return "ok";
          }catch(e){
            if(!(isApiError(e)&&e.offline)){toast(errText(e),true);return "failed";}
            setOffline(true);
          }
        }
        q.push({label,method:"POST",path,body,at:Date.now()});
        save(q);
        toast(store.persistent?"Saved on this device. Reopen with this account to sync.":"Waiting to send. Keep this tab open.");
        return "queued";
      });
    }catch{error();return "failed";}
  },[store,save,toast,error]);

  const syncing=useRef(false);
  const flush=useCallback(async(decision?:"retry"|"discard")=>{
    if(syncing.current||!getToken())return;
    const token=getToken();
    syncing.current=true;
    let sent=false;
    try{
      await store.lock(async()=>{
        if(token!==getToken())return;
        store.migrate();
        const q=store.read();
        display(q);
        if(decision&&q[0]?.problem&&q[0].problem===problem&&reviewing===JSON.stringify([q[0].at,q[0].path,q[0].label])){
          if(decision==="discard")q.shift();else delete q[0].problem;
          save(q);
        }
        while(q.length&&token===getToken()&&!q[0].problem){
          const item=q[0];
          if(!/^\/v1\/(?:tickets\/[\w-]+\/(?:assign|status|comments|photos|progress)|properties\/[\w-]+\/rooms\/[\w-]+\/action)$/.test(item.path)){
            item.problem="Unrecognised queued action. Review this job before discarding.";
            save(q);
            break;
          }
          // Retain a review marker if the browser closes during transmission.
          item.problem=item.label+" · Delivery interrupted. Verify the job before retrying.";
          store.write(q);
          try{
            await api("POST",item.path,item.body);
          }catch(e){
            if(isApiError(e)&&(e.offline||e.status===401)){
              delete item.problem;
              save(q);
              setOffline(e.offline);
              break;
            }
            item.problem=item.label+" — "+errText(e);
            save(q);
            break;
          }
          sent=true;
          q.shift();
          save(q);
          toast("Sent · "+item.label);
        }
        if(!q.length)setOffline(false);
      });
    }catch{error();}
    finally{syncing.current=false;if(sent)onFlushedRef.current();}
  },[store,display,save,toast,error,problem,reviewing]);

  useEffect(()=>{
    const online=()=>void flush();
    const warn=(e:BeforeUnloadEvent)=>{if(count&&!store.persistent){e.preventDefault();e.returnValue=true;}};
    const changed=(e:StorageEvent)=>{if(e.key===store.key)display(store.read());};
    window.addEventListener("storage",changed);
    window.addEventListener("beforeunload",warn);
    window.addEventListener("online",online);
    const timer=window.setInterval(online,20000);
    return ()=>{
      window.removeEventListener("storage",changed);
      window.removeEventListener("beforeunload",warn);
      window.removeEventListener("online",online);
      window.clearInterval(timer);
    };
  },[store,display,flush,count]);
  const retry=()=>void flush("retry");
  const discard=()=>{
    if(problem&&window.confirm("Remove this action from the queue and continue with any remaining actions?"))void flush("discard");
  };

  const cached = useCallback(async <T,>(key: string, path: string): Promise<T> => {
    try {
      const r = await get<T>(path);
      saveJson(CACHE, { ...loadJson<Record<string, unknown>>(CACHE, {}), [key]: r });
      setOffline(false);
      return r;
    } catch (e) {
      if (isApiError(e) && e.offline) {
        setOffline(true);
        const c = loadJson<Record<string, unknown>>(CACHE, {});
        if (key in c) return c[key] as T;
      }
      throw e;
    }
  }, [CACHE]);

  return { problem,retry,discard,count, offline, act, flush, cached };
}
