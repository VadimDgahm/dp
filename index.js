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

    const message = `🤖 Crypto Monitor Bot\n
📊 Статус: ${botState.isActive ? '🟢 АКТИВЕН' : '🔴 ВЫКЛЮЧЕН'}
⏰ Интервал: 10 секунд
💰 Мониторинг: ${config.MONITORING_COINS.length} монет

Команды:
/start - Информация о боте
/on - 🔵 Включить мониторинг
/off - 🔴 Выключить мониторинг
/status - 📊 Статус бота
/addcoin (coin) - ➕ Добавить монету
/removecoin (coin) - ➖ Удалить монету
/setthreshold (percent) - 📈 Установить порог`;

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
Порог уведомлений: ${config.THRESHOLD_PERCENT}%`;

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
bot.onText(/\/setthreshold (-?\d+)/, (msg, match) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const percent = parseInt(match[1]);

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    config.THRESHOLD_PERCENT = percent;
    bot.sendMessage(chatId, `✅ Порог уведомлений установлен: ${percent}%`);
});

// Функции для работы с API (остаются без изменений)
async function getPricesFromBinance() {
    try {
        console.log('📡 Запрос данных с Binance...');
        const response = await axios.get(
            'https://api.binance.com/api/v3/ticker/24hr',
            { timeout: 5000 }
        );

        const result = response.data
            .filter(ticker => ticker.symbol.endsWith('USDT'))
            .map(ticker => {
                const coinSymbol = ticker.symbol.replace('USDT', '').toLowerCase();
                return {
                    id: coinSymbol,
                    symbol: coinSymbol.toUpperCase(),
                    name: coinSymbol,
                    current_price: parseFloat(ticker.lastPrice),
                    price_change_percentage: parseFloat(ticker.priceChangePercent),
                    volume: parseFloat(ticker.volume),
                    high: parseFloat(ticker.highPrice),
                    low: parseFloat(ticker.lowPrice)
                };
            })
            .filter(coin => config.MONITORING_COINS.includes(coin.id));

        console.log(`✅ Найдено монет: ${result.length}`);
        console.log(`📊 Монеты: ${result.map(coin => coin.symbol).join(', ')}`);

        return result;
    } catch (error) {
        console.error('❌ Ошибка Binance:', error.message);
        return [];
    }
}

function calculatePriceChange(currentPrice, previousPrice) {
    if (!previousPrice || previousPrice === 0) return 0;
    return ((currentPrice - previousPrice) / previousPrice) * 100;
}

async function sendTelegramNotification(coin, currentPrice, changePercent) {
    const emoji = changePercent <= 0 ? '🔻' : '🔺';
    const trend = changePercent <= 0 ? 'УПАЛА' : 'ВЫРОСЛА';

    const message = `${emoji} ALERT: ${coin.symbol} ${trend} на ${Math.abs(changePercent).toFixed(2)}%!\n
Цена: $${currentPrice.toFixed(2)}
Изменение: ${changePercent.toFixed(2)}%`;

    try {
        await bot.sendMessage(config.TELEGRAM_CHAT_ID, message);
        console.log(`📤 Уведомление: ${coin.symbol}`);
    } catch (error) {
        console.error('❌ Ошибка Telegram:', error.message);
    }
}

async function monitorCryptocurrencies() {
    if (!botState.isActive) {
        console.log('⏸️  Мониторинг отключен, пропускаем проверку');
        return;
    }

    try {
        console.log('🔍 Начинаем проверку...');
        const coins = await getPricesFromBinance();
        botState.apiCallCount++;
        botState.lastApiCallTime = Date.now();

        console.log(`📊 Получено ${coins.length} монет для обработки`);

        if (coins.length === 0) {
            console.log('⚠️  Не получено данных о монетах');
            return;
        }

        let processed = 0;
        for (const coin of coins) {
            const previousPrice = botState.previousPrices[coin.id];
            const currentPrice = coin.current_price;

            console.log(`💰 ${coin.symbol}: $${currentPrice} (предыдущая: ${previousPrice || 'нет'})`);

            if (previousPrice && previousPrice > 0) {
                const changePercent = calculatePriceChange(currentPrice, previousPrice);
                console.log(`📈 ${coin.symbol}: изменение ${changePercent.toFixed(2)}%`);

                if (Math.abs(changePercent) >= config.THRESHOLD_PERCENT) {
                    console.log(`🚨 ALERT: ${coin.symbol} упала на ${changePercent.toFixed(2)}%`);
                    await sendTelegramNotification(coin, currentPrice, changePercent);
                }
            } else {
                console.log(`✅ Первое получение цены для ${coin.symbol}`);
            }

            botState.previousPrices[coin.id] = currentPrice;
            processed++;
        }

        console.log(`✅ Обработано ${processed} монет`);
        console.log(`📋 Всего отслеживается: ${Object.keys(botState.previousPrices).length} монет`);

    } catch (error) {
        console.error('❌ Ошибка мониторинга:', error.message);
    }
}

function startMonitoring() {
    console.log('🟢 Запуск мониторинга...');

    // Очищаем предыдущий интервал если был
    if (botState.monitoringInterval) {
        clearInterval(botState.monitoringInterval);
    }

    // Запускаем мониторинг каждые 10 секунд
    botState.monitoringInterval = setInterval(monitorCryptocurrencies, 10000);

    // Первая проверка сразу
    setTimeout(monitorCryptocurrencies, 1000);
}

function stopMonitoring() {
    console.log('🔴 Остановка мониторинга...');

    if (botState.monitoringInterval) {
        clearInterval(botState.monitoringInterval);
        botState.monitoringInterval = null;
    }

    // Очищаем цены
    botState.previousPrices = {};
}

// Команда для проверки доступных монет /coins
bot.onText(/\/coins/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    try {
        const response = await axios.get(
            'https://api.binance.com/api/v3/ticker/24hr',
            { timeout: 5000 }
        );

        const allCoins = response.data
            .filter(ticker => ticker.symbol.endsWith('USDT'))
            .map(ticker => ticker.symbol.replace('USDT', '').toLowerCase())
            .sort();

        // Показываем первые 20 монет
        const message = `📊 Доступные монеты на Binance (первые 20):\n\n${allCoins.slice(0, 20).join(', ')}\n\n...и еще ${allCoins.length - 20} других`;

        bot.sendMessage(chatId, message);
    } catch (error) {
        bot.sendMessage(chatId, '❌ Ошибка при получении списка монет');
    }
});

// Команда для проверки текущих цен /prices
bot.onText(/\/prices/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;

    if (!isUserAuthorized(userId)) {
        bot.sendMessage(chatId, '❌ У вас нет прав для управления ботом');
        return;
    }

    const coins = await getPricesFromBinance();

    if (coins.length === 0) {
        bot.sendMessage(chatId, '❌ Не удалось получить цены');
        return;
    }

    const message = coins.map(coin =>
        `${coin.symbol}: $${coin.current_price.toFixed(2)}`
    ).join('\n');

    bot.sendMessage(chatId, `📊 Текущие цены:\n\n${message}`);
});

// Веб-сервер
app.get('/', (req, res) => {
    res.json({
        status: botState.isActive ? 'active' : 'inactive',
        monitored_coins: config.MONITORING_COINS,
        api_calls: botState.apiCallCount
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