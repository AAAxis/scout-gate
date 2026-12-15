import {native} from '../native';
export type OutreachRequest={requestId:string;profileId?:string;rootId?:string};
export type PairOffer={id:string;orgId:string;ownerId:string;keyId:string;folderIds:string[];tokenHash:string};
export const outreachNative=native as typeof native & {
 outreachAttestSearch?:(jobId:string)=>Promise<unknown>;
 outreachPair?:(keyId:string,folderIds:string[])=>Promise<PairOffer>;
 outreachConfirm?:()=>Promise<{state:string}>;
 onOutreachResolve?:(callback:(request:OutreachRequest)=>void)=>()=>void;
 sendOutreachResolve?:(requestId:string,result:unknown,error?:string)=>void;
};
