import { startBot } from './bot.js';
import { startBridge } from './bridge/tcp.js';

startBot(); // nhận lệnh trade trong chat riêng, /ea, /tpr
startBridge(); // TCP cho EA MT5 nhận lệnh từ bot
