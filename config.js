require('dotenv').config();

module.exports = {
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID: process.env.TELEGRAM_CHAT_ID,
    // Используем символы как в Binance (без 'coin' на конце)
    MONITORING_COINS: ['bitcoin', 'ethereum', 'binancecoin', 'solana', 'cardano'],
    THRESHOLD_PERCENT: 5,
    CHECK_INTERVAL: '*/5 * * * *',
    API_SOURCE: 'coingecko',
    USE_MOCK_DATA: false,
    RATE_LIMIT_DELAY: 1000,
    ADMIN_USER_IDS: process.env.ADMIN_USER_IDS ? process.env.ADMIN_USER_IDS.split(',') : []
};
