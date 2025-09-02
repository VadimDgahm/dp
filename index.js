const axios = require('axios');
const cron = require('node-cron');
const TelegramBot = require('node-telegram-bot-api');
const express = require('express');
const config = require('./config');

const bot = new TelegramBot(config.TELEGRAM_BOT_TOKEN, { polling: true });
const app = express();
const PORT = process.env.PORT || 3000;

// Состояние бота
let botState = {
    isActive: false,
    previousPrices: {},
    apiCallCount: 0,
    lastApiCallTime: Date.now(),
    monitoringInterval: null,
    authorizedUsers: new Set(config.ADMIN_USER_IDS)
};

// Переменные для CoinGecko API
let coingeckoCallCount = 0;
let lastCoinGeckoCall = 0;
let coinGeckoCache = {};
let cacheTimestamp = 0;

// Проверка прав пользователя
function isUserAuthorized(userId) {
    return botState.authorizedUsers.has(userId.toString()) ||
        config.ADMIN_USER_IDS.includes(userId.toString());
}

// Команда старта /start
bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    const message = `🤖 Crypto Monitor Bot (CoinGecko)\n
📊 Статус: ${botState.isActive ? '🟢 АКТИВЕН' : '🔴 ВЫКЛЮЧЕН'}
⏰ Интервал: 5 минут
💰 Мониторинг: ${config.MONITORING_COINS.length} монет
📈 API: CoinGecko
🔔 Порог: ±${config.THRESHOLD_PERCENT}%

Команды:
/start - Информация о боте
/on - 🔵 Включить мониторинг
/off - 🔴 Выключить мониторинг
/status - 📊 Статус бота
/addcoin (coin) - ➕ Добавить монету
/removecoin (coin) - ➖ Удалить монету
/setthreshold (percent) - 📈 Установить порог
/prices - 💰 Текущие цены`;

    bot.sendMessage(chatId, message);
});

// Включение бота /on
bot.onText(/\/on/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    if (botState.isActive) {
        bot.sendMessage(chatId, '✅ Бот уже активен');
        return;
    }

    botState.isActive = true;
    startMonitoring();
    bot.sendMessage(chatId, '🟢 Бот ВКЛЮЧЕН! Мониторинг запущен');
});

// Выключение бота /off
bot.onText(/\/off/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    if (!botState.isActive) {
        bot.sendMessage(chatId, '✅ Бот уже выключен');
        return;
    }

    botState.isActive = false;
    stopMonitoring();
    bot.sendMessage(chatId, '🔴 Бот ВЫКЛЮЧЕН! Мониторинг остановлен');
});

// Статус бота /status
bot.onText(/\/status/, (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    const statusMessage = `📊 Статус бота:\n
Состояние: ${botState.isActive ? '🟢 АКТИВЕН' : '🔴 ВЫКЛЮЧЕН'}
Запросов к API: ${botState.apiCallCount}
Монет в отслеживании: ${Object.keys(botState.previousPrices).length}
Последняя проверка: ${new Date(botState.lastApiCallTime).toLocaleTimeString()}
Мониторинг: ${config.MONITORING_COINS.join(', ')}
Порог уведомлений: ±${config.THRESHOLD_PERCENT}%
API: CoinGecko
Вызовов CoinGecko: ${coingeckoCallCount}/мин`;

    bot.sendMessage(chatId, statusMessage);
});

// Добавление монеты /addcoin
bot.onText(/\/addcoin (.+)/, (msg, match) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const coin = match[1].toLowerCase();

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    if (config.MONITORING_COINS.includes(coin)) {
        bot.sendMessage(chatId, `✅ Монета ${coin} уже в списке`);
        return;
    }

    config.MONITORING_COINS.push(coin);
    bot.sendMessage(chatId, `✅ Монета ${coin} добавлена в отслеживание`);
});

// Удаление монеты /removecoin
bot.onText(/\/removecoin (.+)/, (msg, match) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const coin = match[1].toLowerCase();

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    const index = config.MONITORING_COINS.indexOf(coin);
    if (index === -1) {
        bot.sendMessage(chatId, `❌ Монета ${coin} не найдена в списке`);
        return;
    }

    config.MONITORING_COINS.splice(index, 1);
    delete botState.previousPrices[coin];
    bot.sendMessage(chatId, `✅ Монета ${coin} удалена из отслеживания`);
});

// Установка порога /setthreshold
bot.onText(/\/setthreshold (\d+)/, (msg, match) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const percent = parseInt(match[1]);

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    config.THRESHOLD_PERCENT = percent;
    bot.sendMessage(chatId, `✅ Порог уведомлений установлен: ±${percent}%`);
});

// Функция для CoinGecko API с кэшированием
async function getPricesFromCoinGecko() {
    const now = Date.now();

    // Используем кэш если данные свежие (младше 5 минут)
    if (now - cacheTimestamp < 300000 && Object.keys(coinGeckoCache).length > 0) {
        console.log('📦 Используем кэшированные данные CoinGecko');
        return Object.values(coinGeckoCache);
    }

    // Проверяем лимиты API (30 запросов в минуту)
    if (coingeckoCallCount >= 30 && now - lastCoinGeckoCall < 60000) {
        const waitTime = 60000 - (now - lastCoinGeckoCall);
        console.log(`⏳ Лимит API, ждем ${waitTime/1000} секунд...`);
        await new Promise(resolve => setTimeout(resolve, waitTime));
        coingeckoCallCount = 0;
    }

    try {
        console.log('📡 Запрос данных с CoinGecko...');

        const response = await axios.get(
            'https://api.coingecko.com/api/v3/coins/markets',
            {
                params: {
                    vs_currency: 'usd',
                    ids: config.MONITORING_COINS.join(','),
                    order: 'market_cap_desc',
                    per_page: 100,
                    page: 1,
                    sparkline: false,
                    price_change_percentage: '24h'
                },
                timeout: 15000
            }
        );

        coingeckoCallCount++;
        lastCoinGeckoCall = Date.now();
        cacheTimestamp = now;

        // Обновляем кэш
        response.data.forEach(coin => {
            coinGeckoCache[coin.id] = coin;
        });

        console.log(`✅ Получено ${response.data.length} монет от CoinGecko`);
        return response.data;

    } catch (error) {
        console.error('❌ Ошибка CoinGecko API:', error.message);

        if (error.response?.status === 429) {
            console.log('🚫 Превышен лимит запросов, используем кэш');
        }

        // Возвращаем кэшированные данные при ошибке
        return Object.values(coinGeckoCache);
    }
}

function calculatePriceChange(currentPrice, previousPrice) {
    if (!previousPrice || previousPrice === 0) return 0;
    return ((currentPrice - previousPrice) / previousPrice) * 100;
}

async function sendTelegramNotification(coin, currentPrice, changePercent, isPump) {
    const emoji = isPump ? '🚀' : '🔻';
    const trend = isPump ? 'ВЫРОСЛА' : 'УПАЛА';
    const color = isPump ? '🟢' : '🔴';

    const message = `${emoji} ${color} ALERT: ${coin.name} (${coin.symbol.toUpperCase()}) ${trend} на ${Math.abs(changePercent).toFixed(2)}%!\n
💰 Цена: $${currentPrice.toFixed(2)}
📊 Изменение: ${changePercent.toFixed(2)}%
🏆 Ранг: #${coin.market_cap_rank}
📈 Капитализация: $${coin.market_cap?.toLocaleString() || 'N/A'}
🔄 Объем 24ч: $${coin.total_volume?.toLocaleString() || 'N/A'}

🕐 ${new Date().toLocaleTimeString()}
📅 ${new Date().toLocaleDateString()}`;

    try {
        await bot.sendMessage(config.TELEGRAM_CHAT_ID, message);
        console.log(`📤 Уведомление отправлено: ${coin.symbol.toUpperCase()}`);
    } catch (error) {
        console.error('❌ Ошибка Telegram:', error.message);
    }
}

async function monitorCryptocurrencies() {
    if (!botState.isActive) {
        console.log('⏸️  Мониторинг отключен');
        return;
    }

    try {
        console.log('🔍 Начинаем проверку CoinGecko...');
        const coins = await getPricesFromCoinGecko();
        botState.apiCallCount++;
        botState.lastApiCallTime = Date.now();

        if (coins.length === 0) {
            console.log('⚠️  Нет данных для обработки');
            return;
        }

        let alertsSent = 0;
        for (const coin of coins) {
            const previousPrice = botState.previousPrices[coin.id];
            const currentPrice = coin.current_price;

            if (previousPrice && previousPrice > 0) {
                const changePercent = calculatePriceChange(currentPrice, previousPrice);

                // Проверяем диапазон ±5%
                if (Math.abs(changePercent) >= config.THRESHOLD_PERCENT) {
                    const isPump = changePercent > 0;
                    console.log(`🚨 ${coin.symbol.toUpperCase()} ${isPump ? '🟢' : '🔴'} ${Math.abs(changePercent).toFixed(2)}%`);
                    await sendTelegramNotification(coin, currentPrice, changePercent, isPump);
                    alertsSent++;
                }
            }

            botState.previousPrices[coin.id] = currentPrice;
        }

        console.log(`✅ Обработано ${coins.length} монет, уведомлений: ${alertsSent}`);

    } catch (error) {
        console.error('❌ Ошибка мониторинга:', error.message);
    }
}

// Команда для проверки текущих цен /prices
bot.onText(/\/prices/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    const coins = await getPricesFromCoinGecko();

    if (coins.length === 0) {
        bot.sendMessage(chatId, '❌ Не удалось получить цены');
        return;
    }

    const message = coins.map(coin =>
        `${coin.symbol.toUpperCase()}: $${coin.current_price.toFixed(2)} (${coin.price_change_percentage_24h?.toFixed(2) || '0.00'}%)`
    ).join('\n');

    bot.sendMessage(chatId, `📊 Текущие цены:\n\n${message}`);
});


function startMonitoring() {
    console.log('🟢 Запуск минутного мониторинга (CoinGecko)...');

    // Очищаем предыдущие задачи cron если были
    if (botState.monitoringTask) {
        botState.monitoringTask.stop();
    }

    // Запускаем мониторинг по расписанию из config ('* * * * *' - каждая минута)
    botState.monitoringTask = cron.schedule(config.CHECK_INTERVAL, () => {
        if (botState.isActive) {
            monitorCryptocurrencies();
        }
    });

    // Первая проверка сразу
    setTimeout(monitorCryptocurrencies, 2000);
}

function stopMonitoring() {
    console.log('🔴 Остановка мониторинга...');

    if (botState.monitoringTask) {
        botState.monitoringTask.stop();
        botState.monitoringTask = null;
    }

    // Очищаем цены
    botState.previousPrices = {};
}

// Веб-сервер
app.get('/', (req, res) => {
    res.json({
        status: botState.isActive ? 'active' : 'inactive',
        monitored_coins: config.MONITORING_COINS,
        api_calls: botState.apiCallCount,
        coingecko_calls: coingeckoCallCount,
        source: 'coingecko'
    });
});

app.listen(PORT, () => {
    console.log(`🌐 Сервер запущен на порту ${PORT}`);
    console.log('🤖 Бот запущен. Используйте команды в Telegram:');
    console.log('   /on - включить мониторинг');
    console.log('   /off - выключить мониторинг');
    console.log('   /status - статус бота');
});

// Обработка ошибок
bot.on('error', (error) => {
    console.error('❌ Ошибка Telegram бота:', error);
});

process.on('unhandledRejection', (error) => {
    console.error('Unhandled Rejection:', error);
});