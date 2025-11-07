import TelegramBot from 'node-telegram-bot-api'
import fs from 'fs'
import path from 'path'
import cron from 'node-cron'

const token = '8557160778:AAF6WBkGurK0-FJDEcsxFbg5RRG8sE2ayr4'
const STATE_FILE = path.resolve('./data/state.json')

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
}
function isValidTimeZone(tz) {
    try {
        if (!tz || typeof tz !== 'string') return false
        if (!tz.includes('/')) return false
        new Intl.DateTimeFormat(undefined, { timeZone: tz })
        return true
    } catch {
        return false
    }
}
function writeFileAtomic(file, dataStr) {
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, dataStr, 'utf8')
    fs.renameSync(tmp, file)
}
class FileDatabase {
    constructor() {
        this.jobs = new Map()
        this.content = this.init()
    }
    content = { users: {} }
    init() {
        const dir = path.dirname(STATE_FILE)
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
        if (!fs.existsSync(STATE_FILE))
            writeFileAtomic(STATE_FILE, JSON.stringify({ users: {} }, null, 2))
        let str = ''
        try {
            str = fs.readFileSync(STATE_FILE, 'utf8')
        } catch {
            str = ''
        }
        if (!str || !str.trim().length) {
            const empty = { users: {} }
            writeFileAtomic(STATE_FILE, JSON.stringify(empty, null, 2))
            return empty
        }
        try {
            const parsed = JSON.parse(str)
            if (!parsed.users || typeof parsed.users !== 'object') parsed.users = {}
            writeFileAtomic(STATE_FILE, JSON.stringify(parsed, null, 2))
            return parsed
        } catch {
            const fallback = { users: {} }
            writeFileAtomic(STATE_FILE, JSON.stringify(fallback, null, 2))
            return fallback
        }
    }
    sync() {
        writeFileAtomic(STATE_FILE, JSON.stringify(this.content, null, 2))
    }
    addUserIfNotExists(id, user) {
        if (!this.content.users[id]) {
            this.content.users[id] = user
            this.sync()
        }
    }
    getUserById(id) {
        return this.content.users[id]
    }
    updateUser(id, patch) {
        const prev = this.content.users[id] || {}
        const merged = {
            ...prev,
            ...patch,
            answers: { ...(prev.answers || {}), ...(patch.answers || {}) }
        }
        this.content.users[id] = merged
        this.sync()
        return merged
    }
    setDailyJob(userId, tz, jobFn) {
        const key = String(userId)
        const prev = this.jobs.get(key)
        if (prev) {
            try {
                prev.stop()
            } catch {}
            this.jobs.delete(key)
        }
        if (!isValidTimeZone(tz)) return
        const task = cron.schedule('0 7 * * *', jobFn, { timezone: tz })
        this.jobs.set(key, task)
    }
}
const db = new FileDatabase()
const bot = new TelegramBot(token, { polling: true })

const contactKeyboard = {
    reply_markup: {
        keyboard: [[{ text: 'Поделиться контактом', request_contact: true }]],
        resize_keyboard: true,
        one_time_keyboard: true
    }
}
const timezoneKeyboard = {
    reply_markup: {
        keyboard: [
            ['Europe/Moscow', 'Asia/Osh', 'Пропустить'],

        ],
        resize_keyboard: true,
        one_time_keyboard: true
    }
}
async function safeSend(chatId, method, ...args) {
    try {
        if (method === 'msg') return await bot.sendMessage(chatId, ...args)
        if (method === 'photo') return await bot.sendPhoto(chatId, ...args)
        if (method === 'video') return await bot.sendVideo(chatId, ...args)
        if (method === 'doc') return await bot.sendDocument(chatId, ...args)
    } catch (e) { console.error('send error', e) }
}
async function askIntro(chatId) {
    await safeSend(chatId, 'msg', 'Привет, я Аня. Я такая же как и ты и хочу счастья и любви. Давай пройдем этот путь вместе!')
}
async function askContact(chatId) {
    await safeSend(chatId, 'msg', 'Поделись контактом — просто нажми кнопку ниже', contactKeyboard)
}
async function askName(chatId) {
    await safeSend(chatId, 'msg', 'Как тебя зовут?')
}
async function askAge(chatId) {
    await safeSend(chatId, 'msg', 'Сколько тебе лет?')
}
async function askJob(chatId) {
    await safeSend(chatId, 'msg', 'Чем занимаешься?')
}
async function askTimezone(chatId) {
    await safeSend(chatId, 'msg', 'Укажи свой часовой пояс в формате IANA. Например: Europe/Moscow.', timezoneKeyboard)
}
async function saveTimezone(user, text, chatId) {
    const raw = String(text ?? '').trim()
    if (!raw.includes('/')) return false
    const tz = raw.replace(/\s+/g, '')
    if (!isValidTimeZone(tz)) return false
    const userId = user?.from?.id?.toString?.() || user?.id || user?.userId || user?.telegramId || chatId
    if (!userId) return false
    db.updateUser(userId, { tz })
    return true
}
async function processPhotoPlaceholder(user, fileId) {
    await safeSend(user.from.id, 'msg', 'Обрабатываю фото... (заглушка)')
    await delay(2000)
    await safeSend(user.from.id, 'photo', fileId, { caption: 'Вот твой стилизованный результат' })
}
async function generateVideoPlaceholder(user) {
    await safeSend(user.from.id, 'msg', 'Генерирую видео... (заглушка)')
    await delay(3000)
    await safeSend(user.from.id, 'msg', 'Видео готово! (заглушка)')
}
async function createFramePlaceholder(user, fileId) {
    await safeSend(user.from.id, 'msg', 'Создаю рамку для фото... (заглушка)')
    await delay(2000)
    await safeSend(user.from.id, 'photo', fileId, { caption: 'Рамка "Я выбираю себя"' })
}

bot.onText(/\/start/, async (msg) => {
    const userId = msg.from.id.toString()
    let user = db.getUserById(userId)
    if (!user) {
        user = { from: msg.from, chat: msg.chat, step: 0, day: 0, tz: null, answers: {} }
        db.addUserIfNotExists(userId, user)
    }
    await safeSend(msg.chat.id, 'msg', 'Нажимая кнопку "Начать", вы соглашаетесь с условиями и политикой конфиденциальности.')
    await delay(1000)
    await safeSend(msg.chat.id, 'msg', 'Добро пожаловать! Начинаем твой путь к мечте!')
    await delay(1000)
    await safeSend(msg.chat.id, 'msg', 'Нажми "Начать" чтобы пройти первую неделю.', {
        reply_markup: {
            keyboard: [['Начать']],
            resize_keyboard: true,
            one_time_keyboard: true
        }
    })
    db.updateUser(userId, { day: 0, step: 0 })
})

bot.on('message', async (msg) => {
    const userId = msg.from.id.toString()
    const text = typeof msg.text === 'string' ? msg.text.trim() : ''
    let user = db.getUserById(userId)
    if (!user) {
        user = { from: msg.from, chat: msg.chat, step: 0, day: 0, tz: null, answers: {} }
        db.addUserIfNotExists(userId, user)
    }


    if (msg.contact && !user.contact) {
        db.updateUser(userId, { contact: msg.contact, step: 4 })
        await safeSend(msg.chat.id, 'msg', `Спасибо! Контакт получен: ${msg.contact.phone_number}`)
        await askName(userId)
        return
    } else if (msg.contact) {
        return
    }

    if (text === 'Начать' && user.step === 0) {
        await askIntro(userId)
        await delay(1200)
        await askContact(userId)
        db.updateUser(userId, { step: 1, day: 1 })
        return
    }

    if (user.day === 1) {
        switch (user.step) {
            case 1:
                await safeSend(userId, 'msg', 'Пожалуйста, поделись контактом, нажав кнопку.')
                break
            case 4:
                if (text.length > 0) {
                    db.updateUser(userId, { name: text, step: 5 })
                    await safeSend(userId, 'msg', `Приятно познакомиться, ${text}! Сколько тебе лет?`)
                } else {
                    await askName(userId)
                }
                break
            case 5:
                const age = Number(text.replace(/\D/g, ''))
                if (age && age > 0 && age < 120) {
                    db.updateUser(userId, { age, step: 6 })
                    await safeSend(userId, 'msg', 'Чем занимаешься?')
                } else {
                    await safeSend(userId, 'msg', 'Пожалуйста, введи возраст числом от 1 до 80.')
                }
                break
            case 6:
                if (text.length > 0) {
                    db.updateUser(userId, { job: text, step: 7 })
                    await safeSend(userId, 'msg', 'Спасибо! Следующий шаг — укажи часовой пояс.')
                    await askTimezone(userId)
                } else {
                    await askJob(userId)
                }
                break
            case 7:
                if (text.includes('/') || text.toLowerCase() === 'пропустить') {
                    if (text.toLowerCase() === 'пропустить') {
                        await safeSend(userId, 'msg', 'Пропускаем настройку времени. Продолжаем?')
                        db.updateUser(userId, { step: 8 })
                    } else {
                        const ok = await saveTimezone(user, text, msg.chat.id)
                        if (ok) {
                            await safeSend(userId, 'msg', 'Часовой пояс сохранён. Продолжим?')
                            db.updateUser(userId, { step: 8 })
                        } else {
                            await askTimezone(userId)
                            return
                        }
                    }
                } else {
                    await askTimezone(userId)
                }
                break
            case 8:
                await generateVideoPlaceholder(user)
                await safeSend(userId, 'msg', 'Отправь своё любимое фото для мотивации.')
                db.updateUser(userId, { step: 9 })
                break
            case 9:
                if (msg.photo?.length) {
                    const fileId = msg.photo[msg.photo.length - 1].file_id
                    const views = Math.floor(Math.random() * 900 + 100)
                    await safeSend(userId, 'msg', `Отлично!`)
                    db.updateUser(userId, { step: 10 })
                    await safeSend(userId, 'msg', 'Что именно зажигает твою душу? Опиши свою мечту (точку Б).')
                } else {
                    await safeSend(userId, 'msg', 'Пожалуйста, отправь фото одним сообщением.')
                }
                break
            case 10:
                if (text.length > 0) {
                    db.updateUser(userId, { answers: { ...(user.answers || {}), pointB: text }, step: 11 })
                    await safeSend(userId, 'msg', 'Спасибо! Выложи пост в VK (или иной соцсети) и напиши "Готово", когда выполнишь.')
                } else {
                    await safeSend(userId, 'msg', 'Опиши, пожалуйста, свою точку Б — мечту.')
                }
                break
            case 11:
                if (/готово/i.test(text)) {
                    await safeSend(userId, 'msg', 'Отлично! Завтра ждем статистику просмотров. Пришли скрин статистики ')
                    db.updateUser(userId, { day: 2, step: 1 })
                } else {
                    await safeSend(userId, 'msg', 'Напиши "Готово", когда выложишь пост.')
                }
                break
            default:
                await safeSend(userId, 'msg', 'Жду твоих действий. Напиши/отправь нужное в рамках диалога.')
        }
        return
    }

    if (user.day === 2) {
        if (user.step === 1 && msg.photo?.length) {
            const views = Math.floor(Math.random() * 900 + 100)
            await safeSend(userId, 'msg', `Анализ готов! Твой пост увидело ${views} человек!`)
            await delay(1200)
            await safeSend(userId, 'msg', 'Что ты ощущаешь после такого результата? Опиши своими словами.')
            db.updateUser(userId, { step: 2 })
            return
        }
        if (user.step === 2 && text.length > 0) {
            await safeSend(userId, 'msg', 'Спасибо за ответ! Пришли ещё одно фото — получишь сюрприз.')
            db.updateUser(userId, { step: 3 })
            return
        }
        if (user.step === 3 && msg.photo?.length) {
            const fileId = msg.photo[msg.photo.length - 1].file_id
            await createFramePlaceholder(user, fileId)
            db.updateUser(userId, { step: 4 })
            await safeSend(userId, 'msg', 'Поставь это фото на заставку! Завтра начнем следующий день.')
            return
        }
        if (user.step === 4 && (text.length > 0 || msg.photo || true)) {
            await safeSend(userId, 'msg', 'Переходим к дню 3.')
            db.updateUser(userId, { day: 3, step: 1 })
            return
        }
        await safeSend(userId, 'msg', 'Жду твои действия для второго дня.')
        return
    }
    if (user.day === 3) {
        if (user.step === 1) {
            await safeSend(userId, 'msg', 'Напиши, от чего ты получаешь энергию?')
            db.updateUser(userId, { step: 2 })
            return
        }
        if (user.step === 2 && text.length > 0) {
            await safeSend(userId, 'msg', 'Спасибо! Отправь фото/видео дня, чтобы поделиться своим настроем.')
            db.updateUser(userId, { step: 3 })
            return
        }
        if (user.step === 3 && (msg.photo?.length || msg.video || text.length > 0)) {
            await safeSend(userId, 'msg', 'Третий день завершается. Готов перейти к следующему? Напиши "да".')
            db.updateUser(userId, { step: 4 })
            return
        }
        if (user.step === 4 && /да/i.test(text)) {
            await safeSend(userId, 'msg', 'Стартует День 4!')
            db.updateUser(userId, { day: 4, step: 1 })
            return
        }
        await safeSend(userId, 'msg', 'Жду шагов третьего дня.')
        return
    }

    if (user.day === 4) {
        if (user.step === 1) {
            await safeSend(userId, 'msg', 'Сегодня день осознанности! Напиши, что нового узнал о себе.')
            db.updateUser(userId, { step: 2 })
            return
        }
        if (user.step === 2 && text.length > 0) {
            await safeSend(userId, 'msg', 'Спасибо! Теперь выбери предмет или дело, которым займешься сегодня и поделись фото.')
            db.updateUser(userId, { step: 3 })
            return
        }
        if (user.step === 3 && msg.photo?.length) {
            await safeSend(userId, 'msg', 'Супер! День завершается, готов идти дальше? Напиши "да".')
            db.updateUser(userId, { step: 4 })
            return
        }
        if (user.step === 4 && /да/i.test(text)) {
            await safeSend(userId, 'msg', 'Стартует День 5!')
            db.updateUser(userId, { day: 5, step: 1 })
            return
        }
        await safeSend(userId, 'msg', 'Жду выполнения задания дня.')
        return
    }

    if (user.day === 5) {
        if (user.step === 1) {
            await safeSend(userId, 'msg', 'Сегодня поддержка! Напиши кому хочешь помочь или поддержать.')
            db.updateUser(userId, { step: 2 })
            return
        }
        if (user.step === 2 && text.length > 0) {
            await safeSend(userId, 'msg', 'Здорово! Действуй — отправь фото или сообщение результата.')
            db.updateUser(userId, { step: 3 })
            return
        }
        if (user.step === 3 && (msg.photo?.length || text.length > 0)) {
            await safeSend(userId, 'msg', 'Пятый день завершен. Готов двигаться дальше? Напиши "да".')
            db.updateUser(userId, { step: 4 })
            return
        }
        if (user.step === 4 && /да/i.test(text)) {
            await safeSend(userId, 'msg', 'Стартует День 6!')
            db.updateUser(userId, { day: 6, step: 1 })
            return
        }
        await safeSend(userId, 'msg', 'Жду действия поддержки или результата.')
        return
    }

    if (user.day === 6) {
        if (user.step === 1) {
            await safeSend(userId, 'msg', 'Сегодня эксперимент! Придумай необычное действие для себя и воплоти его.')
            db.updateUser(userId, { step: 2 })
            return
        }
        if (user.step === 2 && text.length > 0) {
            await safeSend(userId, 'msg', 'Классно! Теперь поделись фото или коротким видео о своем эксперименте.')
            db.updateUser(userId, { step: 3 })
            return
        }
        if (user.step === 3 && (msg.photo?.length || msg.video)) {
            await safeSend(userId, 'msg', 'Шестой день завершён, готов к финалу? Напиши "да".')
            db.updateUser(userId, { step: 4 })
            return
        }
        if (user.step === 4 && /да/i.test(text)) {
            await safeSend(userId, 'msg', 'Финальный День 7!')
            db.updateUser(userId, { day: 7, step: 1 })
            return
        }
        await safeSend(userId, 'msg', 'Жду фото или видео эксперимента.')
        return
    }

    if (user.day === 7) {
        if (user.step === 1) {
            await safeSend(userId, 'msg', 'Поздравляю, ты прошёл неделю! Напиши, что дал тебе этот опыт.')
            db.updateUser(userId, { step: 2 })
            return
        }
        if (user.step === 2 && text.length > 0) {
            await safeSend(userId, 'msg', 'Потрясающе! Можешь поделиться итоговым фото или видео.')
            db.updateUser(userId, { step: 3 })
            return
        }
        if (user.step === 3 && (msg.photo?.length || msg.video)) {
            await safeSend(userId, 'msg', 'Неделя завершена! Ты молодец!')
            db.updateUser(userId, { step: 4 })
            return
        }
        await safeSend(userId, 'msg', 'Жду итоговый отклик или фото.')
        return
    }
})

bot.on('polling_error', err => console.error('Polling error:', err))
