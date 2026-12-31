const {test}=require('node:test');
const assert=require('node:assert/strict');
const {sensorConsumption}=require('../src/modules/fleetx/fuel/sensorFuelConsumption');
test('one invalid daily balance preserves every other available day for any vehicle',()=>{
 for(const vehicle of ['EX103','TR1616','TR8237','OTHER']){
  const raw=[['2026-12-30 00:00:00',400],['2026-12-30 23:59:00',300],['2026-12-31 23:59:00',300.55],['2027-01-01 23:59:00',250]].map(([timeStamp,fuel])=>({vehicleNumber:vehicle,timeStamp,otherAttributes:{fuel}}));
  const report=sensorConsumption({start:Date.parse('2026-12-30T00:00:00+05:30'),end:Date.parse('2027-01-01T23:59:59+05:30')},vehicle,raw,{alarms:[]});
  assert.equal(report.days[0].litres,100);assert.equal(report.days[1].litres,null);assert.ok(Math.abs(report.days[2].litres-50.55)<.001);assert.equal(report.total,150.55);
 }
});
