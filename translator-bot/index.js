require('dotenv').config();
const fs = require('fs');
const path = require('path');
const express = require('express');
const TelegramBot = require('node-telegram-bot-api');
const axios = require('axios');

const app = express();
app.use(express.json());

const token = process.env.BOT_TOKEN;
const PORT = Number(process.env.PORT) || 3000;

const LIBRETRANSLATE_URL =
    process.env.LIBRETRANSLATE_URL || 'https://libretranslate.de/translate';
const LIBRETRANSLATE_FALLBACK_URL =
    process.env.LIBRETRANSLATE_FALLBACK_URL || '';
const LIBRETRANSLATE_API_KEY = process.env.LIBRETRANSLATE_API_KEY || '';
const ENABLE_MYMEMORY_FALLBACK =
    process.env.ENABLE_MYMEMORY_FALLBACK !== 'false';

const LANG_STORE_PATH = path.join(__dirname, 'user_languages.json');

if (!token) {
    console.error('Xato: .env faylida BOT_TOKEN ko‘rsatilmagan!');
    process.exit(1);
}

const bot = new TelegramBot(token, { polling: true });

bot.on('polling_error', (err) => {
    console.error('Polling xatosi:', err.code || err.message);
});

process.on('unhandledRejection', (reason) => {
    console.error('Ushlanmagan Promise rad etilishi:', reason);
});

// Saqlangan tillarni fayldan yuklash
function loadUserLanguages() {
    try {
        if (fs.existsSync(LANG_STORE_PATH)) {
            const raw = fs.readFileSync(LANG_STORE_PATH, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
            }
        }
    } catch (err) {
        console.error('Tillarni yuklashda xato:', err.message);
    }
    return {};
}

// Tanlangan tilni faylga xavfsiz (atomic) saqlash
function saveUserLanguages(data) {
    try {
        const tempPath = `${LANG_STORE_PATH}.${process.pid}.tmp`;
        fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
        fs.renameSync(tempPath, LANG_STORE_PATH);
    } catch (err) {
        console.error('Tillarni saqlashda xato:', err.message);
    }
}

const userLanguages = loadUserLanguages();

const languages = {
    en: '🇬🇧 Inglizcha',
    ru: '🇷🇺 Ruscha',
    uz: "🇺🇿 O'zbekcha",
    tr: '🇹🇷 Turkcha',
    de: '🇩🇪 Nemischa',
    es: '🇪🇸 Ispancha',
    fr: '🇫🇷 Fransuzcha'
};

function escapeHtml(str = '') {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Uzun matnni Telegram 4096 belgi limitidan xavfsiz oshmaydigan bo'laklarga bo'lish
function splitText(str, maxLen = 3500) {
    const text = String(str || '');
    if (!text) return [''];

    const chunks = [];
    for (let i = 0; i < text.length; i += maxLen) {
        chunks.push(text.slice(i, i + maxLen));
    }
    return chunks;
}

// Bitta LibreTranslate nuqtasiga so'rov yuborish
async function requestLibreTranslate(url, text, targetLang) {
    const payload = {
        q: text,
        source: 'auto',
        target: targetLang,
        format: 'text'
    };

    if (LIBRETRANSLATE_API_KEY) {
        payload.api_key = LIBRETRANSLATE_API_KEY;
    }

    const response = await axios.post(url, payload, {
        headers: { 'Content-Type': 'application/json' },
        timeout: 12000
    });

    const translated = response.data && response.data.translatedText;
    return typeof translated === 'string' && translated.trim()
        ? translated.trim()
        : null;
}

// Zaxira (fallback) sifatida MyMemory API orqali tarjima qilish
async function requestMyMemoryTranslate(text, targetLang) {
    // MyMemory so'rov uzunligi cheklanganligi sababli juda uzun matnda o'tkazib yuboriladi
    if (text.length > 500) return null;

    const response = await axios.get('https://api.mymemory.translated.net/get', {
        params: {
            q: text,
            langpair: `autodetect|${targetLang}`
        },
        timeout: 10000
    });

    const translated =
        response.data &&
        response.data.responseData &&
        response.data.responseData.translatedText;

    if (!translated || typeof translated !== 'string') return null;

    // MyMemory ba'zida xato yoki ogohlantirish matni qaytaradi
    const upper = translated.toUpperCase();
    if (upper.includes('MYMEMORY WARNING') || upper.includes('INVALID LANGUAGE PAIR')) {
        return null;
    }

    return translated.trim();
}

// Asosiy + zaxira provayderlar bilan tarjima qilish
async function translateText(text, targetLang) {
    const endpoints = [LIBRETRANSLATE_URL];
    if (
        LIBRETRANSLATE_FALLBACK_URL &&
        LIBRETRANSLATE_FALLBACK_URL !== LIBRETRANSLATE_URL
    ) {
        endpoints.push(LIBRETRANSLATE_FALLBACK_URL);
    }

    for (const url of endpoints) {
        try {
            const result = await requestLibreTranslate(url, text, targetLang);
            if (result) return result;
        } catch (error) {
            const status = error.response ? error.response.status : 'NO_RESPONSE';
            const apiMsg =
                error.response && error.response.data && error.response.data.error
                    ? error.response.data.error
                    : error.message;
            console.error(`LibreTranslate xatosi (${url}) [${status}]:`, apiMsg);
        }
    }

    if (ENABLE_MYMEMORY_FALLBACK) {
        try {
            const fallbackResult = await requestMyMemoryTranslate(text, targetLang);
            if (fallbackResult) return fallbackResult;
        } catch (error) {
            console.error('MyMemory zaxira xatosi:', error.message);
        }
    }

    return null;
}

function getLanguageKeyboard(currentLang) {
    const keys = Object.keys(languages);
    const inline_keyboard = [];

    for (let i = 0; i < keys.length; i += 2) {
        const row = [];
        for (let j = i; j < i + 2 && j < keys.length; j++) {
            const code = keys[j];
            const label =
                code === currentLang ? `✅ ${languages[code]}` : languages[code];
            row.push({ text: label, callback_data: `lang_${code}` });
        }
        inline_keyboard.push(row);
    }

    return { reply_markup: { inline_keyboard } };
}

function setUserLanguage(chatId, langCode) {
    const key = String(chatId);
    userLanguages[key] = langCode;
    saveUserLanguages(userLanguages);
}

function getUserLanguage(chatId) {
    const key = String(chatId);
    return languages[userLanguages[key]] ? userLanguages[key] : 'en';
}

// /start buyrug'i
bot.onText(/^\/start(?:@\w+)?(?:\s|$)/, async (msg) => {
    const chatId = msg.chat.id;
    const key = String(chatId);

    if (!userLanguages[key]) {
        setUserLanguage(chatId, 'en');
    }

    const currentLangCode = getUserLanguage(chatId);
    const currentLangLabel = languages[currentLangCode];
    const firstName = escapeHtml(msg.from?.first_name || 'Foydalanuvchi');

    await bot.sendMessage(
        chatId,
        `Salom, <b>${firstName}</b>! 👋\n\nMen <b>Translator Bot</b>man. Istalgan matnni yuboring, men uni tanlangan tilga tarjima qilib beraman.\n\nHozirgi til: <b>${escapeHtml(currentLangLabel)}</b>\nTilni o'zgartirish uchun /lang buyrug'ini bosing.\nGuruhda tarjima qilish uchun: <code>/tr matn</code> yoki xabarga reply qiling.`,
        { parse_mode: 'HTML' }
    );
});

// /lang buyrug'i - til tanlash
bot.onText(/^\/lang(?:@\w+)?(?:\s|$)/, async (msg) => {
    const chatId = msg.chat.id;
    const currentLang = getUserLanguage(chatId);

    await bot.sendMessage(
        chatId,
        'Tarjima tilini tanlang:',
        getLanguageKeyboard(currentLang)
    );
});

// Guruh yoki shaxsiy chatda /tr <matn> buyrug'i
bot.onText(/^\/tr(?:@\w+)?(?:\s+([\s\S]+))?$/, async (msg, match) => {
    const chatId = msg.chat.id;
    const textFromArg = match && match[1] ? match[1].trim() : '';
    const textFromReply =
        msg.reply_to_message && msg.reply_to_message.text
            ? msg.reply_to_message.text.trim()
            : '';

    const text = textFromArg || textFromReply;

    if (!text) {
        await bot.sendMessage(
            chatId,
            "Tarjima qilish uchun <code>/tr Salom dunyo</code> deb yozing yoki biror matnli xabarga reply qilib <code>/tr</code> yuboring.",
            { parse_mode: 'HTML' }
        );
        return;
    }

    await handleTranslation(chatId, text, msg.message_id);
});

// Inline tugma bosilganda tilni o'zgartirish
bot.on('callback_query', async (query) => {
    if (!query.message) return;

    const chatId = query.message.chat.id;
    const data = query.data;

    if (!data || !data.startsWith('lang_')) return;

    const selectedLang = data.replace('lang_', '');
    if (!languages[selectedLang]) return;

    const previousLang = getUserLanguage(chatId);
    setUserLanguage(chatId, selectedLang);

    try {
        await bot.answerCallbackQuery(query.id, {
            text: `Til tanlandi: ${languages[selectedLang]}`
        });

        await bot.editMessageText(
            `✅ Tarjima tili <b>${escapeHtml(languages[selectedLang])}</b> ga o'zgartirildi.\nEndi menga istalgan matn yuboring!`,
            {
                chat_id: chatId,
                message_id: query.message.message_id,
                reply_markup: getLanguageKeyboard(selectedLang).reply_markup,
                parse_mode: 'HTML'
            }
        );
    } catch (err) {
        if (
            previousLang === selectedLang &&
            String(err.message || '').includes('message is not modified')
        ) {
            return;
        }
        console.error('Callback xatosi:', err.message);
    }
});

// Tarjima jarayonini yuborish
async function handleTranslation(chatId, text, replyToMessageId) {
    const targetLang = getUserLanguage(chatId);

    try {
        await bot.sendChatAction(chatId, 'typing');
    } catch (_) {}

    const translated = await translateText(text, targetLang);

    if (!translated) {
        await bot.sendMessage(
            chatId,
            "❌ Tarjima xizmatidan javob olinmadi. API manzili, kaliti yoki internet aloqasini tekshirib, birozdan so'ng qayta urinib ko'ring.",
            replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}
        );
        return;
    }

    const chunks = splitText(translated, 3500);
    for (let i = 0; i < chunks.length; i++) {
        const prefix =
            i === 0
                ? `🌐 <b>Tarjima (${escapeHtml(languages[targetLang])}):</b>\n\n`
                : '';
        const extraOptions = {
            parse_mode: 'HTML',
            ...(i === 0 && replyToMessageId
                ? { reply_to_message_id: replyToMessageId }
                : {})
        };

        await bot.sendMessage(chatId, `${prefix}${escapeHtml(chunks[i])}`, extraOptions);
    }
}

// Oddiy matn xabarlarini qayta ishlash
bot.on('message', async (msg) => {
    const chatId = msg.chat.id;
    const chatType = msg.chat.type;
    const rawText = msg.text;

    if (!rawText) return;

    const text = rawText.trim();
    if (!text || text.startsWith('/')) return;

    // Guruhlarda har bir xabarga javob bermaslik uchun faqat botga reply qilinganda tarjima qiladi
    if (chatType === 'group' || chatType === 'supergroup') {
        const botInfo = await bot.getMe().catch(() => null);
        const isReplyToBot =
            Boolean(msg.reply_to_message) &&
            Boolean(botInfo) &&
            msg.reply_to_message.from &&
            msg.reply_to_message.from.id === botInfo.id;

        if (!isReplyToBot) return;
    }

    await handleTranslation(chatId, text, msg.message_id);
});

app.get('/', (req, res) => {
    res.send('Translator Bot serveri ishlayapti!');
});

const server = app.listen(PORT, () => {
    console.log(`Server http://localhost:${PORT} portida ishga tushdi.`);
});

// Serverni to'g'ri to'xtatish
function shutdown(signal) {
    console.log(`${signal} qabul qilindi, bot va server to'xtatilmoqda...`);
    bot.stopPolling().catch(() => {});
    server.close(() => {
        process.exit(0);
    });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));