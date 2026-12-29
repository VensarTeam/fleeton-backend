import {Router} from 'express';
import {requireWebUser} from '../../middleware/bearer.middleware';
import {dieselPricesService} from './diesel-prices.service';
const router=Router();
router.post('/diesel-prices',requireWebUser,async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.json(await dieselPricesService.prices(req.body));
});
export default router;
