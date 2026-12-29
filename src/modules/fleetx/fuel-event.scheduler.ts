import {fuelEventService} from './fuel-event.service';
export function startFleetxFuelEventSync(service=fuelEventService,logger:Pick<Console,'info'|'error'>=console) {
  let stopped=false,running:Promise<void>|undefined;
  const tick=()=>{
    if(stopped||running)return;
    running=service.refreshRecent().then(result=>{logger.info('Fleetx 30-day fuel events saved in SQL Server:',result)})
      .catch(()=>{logger.error('Fuel event sync paused; saved events remain available. Retrying next minute.')})
      .finally(()=>{running=undefined});
  };
  const timer=setInterval(tick,60_000);timer.unref();tick();
  return {async stop(){stopped=true;clearInterval(timer);await running;}};
}
