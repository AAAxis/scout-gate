const fs=require('node:fs');const path=require('node:path');const crypto=require('node:crypto');
function createEnrollmentStore({directory,safeStorage}){
 const file=path.join(directory,'enrollment.enc');
 const supported=()=>safeStorage.isEncryptionAvailable()&&safeStorage.getSelectedStorageBackend?.()!=='basic_text';
 function read(){if(!supported())throw Error('SECURE_STORAGE_REQUIRED');try{return JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
 function write(value){if(!supported())throw Error('SECURE_STORAGE_REQUIRED');fs.mkdirSync(directory,{recursive:true,mode:0o700});const temp=path.join(directory,`pending-${crypto.randomUUID()}`);const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,safeStorage.encryptString(JSON.stringify(value)));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);const d=fs.openSync(directory,'r');try{fs.fsyncSync(d);}finally{fs.closeSync(d);}}
 function create({ownerId,orgId,keyId,folderIds}){if(read())throw Error('ALREADY_ENROLLED');if(!Array.isArray(folderIds)||!folderIds.length||folderIds.some(x=>typeof x!=='string'||!x))throw Error('EXPLICIT_FOLDERS_REQUIRED');const e={id:crypto.randomUUID(),ownerId,orgId,keyId,folderIds:[...new Set(folderIds)].sort(),token:crypto.randomBytes(32).toString('hex'),origin:'https://www.scoutweb.one',confirmed:false};write(e);return offer(e);}
 function offer(e=read()){if(!e)return null;return {id:e.id,orgId:e.orgId,ownerId:e.ownerId,keyId:e.keyId,folderIds:e.folderIds,tokenHash:crypto.createHash('sha256').update(e.token).digest('hex')};}
 return {read,write,create,offer};
}
module.exports={createEnrollmentStore};
