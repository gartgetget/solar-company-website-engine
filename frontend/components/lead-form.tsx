'use client';
import {useEffect,useRef,useState} from 'react';
import Link from 'next/link';
import Script from 'next/script';
import type { EstimateInput } from '@solar/core';
import {apiUrl,post} from '@/lib/public-api';

type Receipt={leadId:string;bookingToken:string;reportToken?:string};
type Widget={render:(node:HTMLElement,options:Record<string,unknown>)=>string;remove:(id:string)=>void;reset:(id:string)=>void};
declare global {interface Window {turnstile?:Widget}}
export default function LeadForm({estimate,monthlyUsageKwh}:{estimate?:EstimateInput & {settingsVersion:number};monthlyUsageKwh?:number}) {
  const [receipt,setReceipt]=useState<Receipt>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [ready,setReady]=useState(false),[captcha,setCaptcha]=useState('');
  const widget=useRef<HTMLDivElement>(null),widgetId=useRef<string|undefined>(undefined);
  const key=process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  useEffect(()=>{if(!ready||!widget.current||!window.turnstile||!key)return;
    widgetId.current=window.turnstile.render(widget.current,{sitekey:key,callback:setCaptcha,'expired-callback':()=>setCaptcha('')});
    return ()=>{if(widgetId.current)window.turnstile?.remove(widgetId.current)};
  },[ready,key]);
  async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const form=new FormData(e.currentTarget);setError('');setBusy(true);
    const utm=Object.fromEntries([...new URLSearchParams(location.search)].filter(([k])=>['utm_source','utm_campaign','utm_medium','utm_term','utm_content'].includes(k)));
    try{setReceipt(await post<Receipt>('/public/leads',{name:form.get('name'),phone:form.get('phone'),address:form.get('address'),monthlyBillCentavos:Math.round(Number(form.get('monthlyBillPesos'))*100),monthlyUsageKwh:Number(form.get('monthlyUsageKwh')),appliances:form.get('appliances'),planningToAddAppliances:form.get('planningToAddAppliances')==='yes',purchaseIntent:form.get('purchaseIntent'),...(estimate?{city:estimate.city,propertyType:estimate.propertyType}:{}),website:form.get('website'),consent:form.has('consent'),estimate,utm,referrer:document.referrer?new URL(document.referrer).origin:undefined,captchaToken:captcha||undefined}))}
    catch(err){setError((err as Error).message);if(widgetId.current){window.turnstile?.reset(widgetId.current);setCaptcha('')}}finally{setBusy(false)}}
  if(receipt)return <section className="panel lead-success" role="status"><h2>Your enquiry is saved.</h2><p>Choose a survey slot to continue.</p><div className="inline-actions"><Link href={'/book/'+receipt.leadId+'?token='+encodeURIComponent(receipt.bookingToken)}>Book a site visit</Link>{receipt.reportToken&&<a referrerPolicy="no-referrer" href={apiUrl+'/public/report/'+receipt.leadId+'.pdf?token='+encodeURIComponent(receipt.reportToken)}>Download estimate PDF</a>}{process.env.NEXT_PUBLIC_WHATSAPP_NUMBER&&<a href={'https://wa.me/'+process.env.NEXT_PUBLIC_WHATSAPP_NUMBER.replace(/\D/g,'')+'?text='+encodeURIComponent('I would like to discuss my rooftop solar enquiry'+(estimate?' for '+estimate.city:'')+'.')}>WhatsApp</a>}</div></section>;
  return <section className="panel" id="enquiry"><h2>{estimate?'Save your estimate and request a survey':'Request a callback'}</h2><form className="form-grid" onSubmit={submit}>
    <label>Name<input autoComplete="name" name="name" required maxLength={100}/></label><label>Contact no.<input autoComplete="tel" name="phone" type="tel" required maxLength={32}/></label>
    <label className="wide">Address<input autoComplete="street-address" name="address" required maxLength={500}/></label>
    <label>Monthly bill (PHP)<input name="monthlyBillPesos" type="number" min="0.01" step="0.01" required defaultValue={estimate?.monthlyBillPaise === undefined ? '' : (estimate.monthlyBillPaise/100).toFixed(2)}/></label>
    <label>Watt usage (kWh, as shown on your bill)<input name="monthlyUsageKwh" type="number" min="0.1" step="any" required defaultValue={estimate?.monthlyUnits ?? monthlyUsageKwh ?? ''}/></label>
    <label className="wide">Appliances<textarea name="appliances" rows={3} required maxLength={1000} placeholder="List your main appliances and quantities"/></label>
    <label className="wide">Planning to add appliances in the future?<select name="planningToAddAppliances" required defaultValue=""><option value="" disabled>Select an answer</option><option value="yes">Yes</option><option value="no">No</option></select></label>
    <label className="wide">Are you still canvassing or have you decided?<select name="purchaseIntent" required defaultValue=""><option value="" disabled>Select your status</option><option value="CANVASSING">Still canvassing</option><option value="DECIDED">Already decided to proceed</option></select></label>
    <label className="honey" aria-hidden>Website<input tabIndex={-1} autoComplete="off" name="website"/></label>
    <label className="wide check"><input name="consent" type="checkbox" required/>I agree to be contacted about this enquiry.</label>
    {key?<><Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" onReady={()=>setReady(true)}/><div ref={widget}/></>:process.env.NODE_ENV==='development'&&<small className="wide">Development mode · CAPTCHA credentials are unconfigured.</small>}
    {error&&<p className="error-msg wide" role="alert">{error}</p>}<button className="button button-primary" disabled={busy||Boolean(key&&!captcha)}>{busy?'Saving…':'Submit enquiry'}</button>
  </form></section>
}

