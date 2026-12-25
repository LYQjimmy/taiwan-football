import {generateKeyPairSync, sign} from "node:crypto";
const origin="https://ops.invalid";
const subject="synthetic-operator";
const issuer="https://fixture.cloudflareaccess.com";
const audience="a".repeat(64);
const {publicKey,privateKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const kid="test-only";
const admin={
  MVP_STAGE:"production",REL_ADMIN_ORIGIN:origin,REL_ADMIN_ISSUER:issuer,REL_ADMIN_AUD:audience,
  REL_ADMIN_SUBJECTS:subject,REL_ADMIN_JWKS:JSON.stringify({keys:[
    {...publicKey.export({format:"jwk"}),kid,alg:"RS256"}]}),
};
function jwt(changes={}) {
  const now=Math.floor(Date.now()/1000);
  const message=[{alg:"RS256",typ:"JWT",kid},{iss:issuer,aud:[audience],sub:subject,type:"app",
    email:"admin@example.invalid",identity_nonce:"test",iat:now,nbf:now,exp:now+600,...changes}]
    .map(x=>Buffer.from(JSON.stringify(x)).toString("base64url")).join(".");
  return message+"."+sign("RSA-SHA256",Buffer.from(message),privateKey).toString("base64url");
}

export {admin,origin,subject,jwt};
export async function grantOperator(db) {
  await db.prepare("INSERT INTO pipeline_leases(lease_name,owner_token,acquired_at,expires_at) VALUES (?,lower(hex(randomblob(32))),'now','2099-01-01T00:00:00.000Z')")
    .bind("rel-admin:"+subject).run();
}
