const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reportErpIdentities,attachReportErpIdentity}=require('../src/modules/fleetx/erp-identity');
test('report identity query joins the full ERP key and preserves null registration versus machine serial',async()=>{
  let query;
  const asset={accnt:'MEX',subcode:76,mjCode:5,name:'Tata Hitachi Model EX200',registration:null,serialNumber:'SP20-65380',project:'Mangaldoi NH - Road Works',locationId:22};
  const identities=await reportErpIdentities({request:()=>({query:async text=>{query=text;return {recordset:[{vehicleId:'3323313',...asset}]}}})});
  assert.match(query,/a.Accnt=m.Accnt AND a.Subcode=m.Subcode AND a.MjCode=m.MjCode/);
  assert.deepEqual(identities.get('3323313'),asset);
  const original={vehicleId:3323313,vehicleNumber:'EX103',fuel:125};
  const rows=attachReportErpIdentity([original,{vehicleId:'99',vehicleNumber:'UNLINKED'}],identities);
  assert.equal(rows[0].vehicleNumber,'EX103');
  assert.deepEqual(rows[0].erpAsset,asset);
  assert.equal(rows[0].fuel,125);
  assert.equal(rows[1].erpAsset,null);
  assert.equal(original.erpAsset,undefined);
});
