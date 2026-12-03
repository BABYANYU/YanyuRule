import {randomUUID} from 'node:crypto';
import {artifactVerification,validArtifactExpectation} from './integrity.mjs';

export function rateLimitDelay(headers, attempt) {
 const hint = headers.get('retry-after')?.trim();
 const delay = /^\d+$/.test(hint) ? Number(hint)*1000 : Date.parse(hint)-Date.now();
 return Math.max(30000*2**attempt, Number.isNaN(delay) ? 0 : delay);
}

// A CDN can briefly serve an older object while its new manifest is already live.
// Retry from the origin with a new cache key; every response must still verify.
export async function verifiedDownload(url,{
 headers={},expected=null,cached=null,maxBytes=25*1024*1024,
 allowUnverified=false,versioned=false,
 fetchImpl=globalThis.fetch,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
 onRetry=()=>{},
}={}){
 if(!(allowUnverified&&expected===null)&&!validArtifactExpectation(expected))throw Error('INVALID_ARTIFACT_HASH '+new URL(url).pathname);
 const verify=bytes=>allowUnverified&&expected===null?'local-only':artifactVerification(bytes,expected);
 let refreshCache=false;
 const target=new URL(url);
 for(let attempt=0;attempt<4;attempt++){
  try{
   const requestHeaders={...headers};
   if(refreshCache){
    target.searchParams.set('_yanyurule_retry',randomUUID());
    delete requestHeaders['If-None-Match'];delete requestHeaders['If-Modified-Since'];
    requestHeaders['Cache-Control']='no-cache';
   }
   const response=await fetchImpl(target,{headers:requestHeaders,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(60000)});
   if(response.status===304&&cached){
    const verification=verify(cached);
    if(!verification)throw Error('SHA256_MISMATCH '+target.pathname);
    return {bytes:cached,verification,notModified:true};
   }
   if(!response.ok){
    const error=Error('HTTP '+response.status+' '+target.pathname);error.status=response.status;
    if(response.status===429){
     error.delayMs=rateLimitDelay(response.headers,attempt);
    }
    await response.body?.cancel();
    if(versioned&&(response.status===404||response.status===410))error.code='UPSTREAM_SNAPSHOT_EXPIRED';
    throw error;
   }
   if(Number(response.headers.get('content-length'))>maxBytes)throw Error('PAGES_SIZE_LIMIT '+target.pathname);
   const chunks=[];let size=0;
   for await(const chunk of response.body){size+=chunk.byteLength;if(size>maxBytes)throw Error('PAGES_SIZE_LIMIT '+target.pathname);chunks.push(chunk);}
   const bytes=Buffer.concat(chunks);
   const verification=verify(bytes);
   if(!verification)throw Error('SHA256_MISMATCH '+target.pathname);
   if(/<!doctype html|<html[\s>]/i.test(bytes.subarray(0,200).toString()))throw Error('Unexpected HTML '+target.pathname);
   return {bytes,verification,notModified:false,etag:response.headers.get('etag'),lastModified:response.headers.get('last-modified')};
  }catch(error){
   if(attempt===3||/PAGES_SIZE_LIMIT/.test(error.message))throw error;
   const rateLimited=error.status===429;
   const delayMs=rateLimited?error.delayMs:1000*2**attempt;
   if(delayMs>180000)throw error;
   refreshCache=!rateLimited;
   onRetry({attempt:attempt+1,error:error.message,delayMs,rateLimited});
   await sleep(delayMs);
  }
 }
}
