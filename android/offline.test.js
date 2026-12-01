const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');

test('Android diary stores, edits, imports and exports records without an API server', async t => {
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const browser = await chromium.launch({executablePath: process.env.BROWSER_PATH || (fs.existsSync(edge) ? edge : undefined)});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true});
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('native-reminders')) {
      localStorage.setItem('balance.reminders.1', JSON.stringify([
        {id:1, name:'Старое расписание', days:[1], time:'09:00', enabled:true}
      ]));
    }
    const key = 'native-reminders';
    window.BalanceAndroid = {
      saveBackup: json => { window.exported = JSON.parse(json); },
      getReminders: legacy => {
        if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, legacy);
        return sessionStorage.getItem(key);
      },
      reminderNotificationsAllowed: () => Boolean(window.allowed),
      exactRemindersAllowed: () => Boolean(window.exact),
      openReminderSettings: () => {
        window.allowed = true;
        window.balanceReminderStatusChanged();
      },
      openExactReminderSettings: () => {
        window.exact = true;
        window.balanceReminderStatusChanged();
      },
      testReminder: () => { window.testDelivered = Boolean(window.allowed); return window.testDelivered; },
      takeReminderDestination: () => {
        const destination = window.pendingDestination;
        window.pendingDestination = null;
        return destination;
      },
      changeReminder: (action, argument) => {
        const items = JSON.parse(sessionStorage.getItem(key));
        if (action === 'add') items.push(JSON.parse(argument));
        if (action === 'delete') items.splice(items.findIndex(item => item.id === Number(argument)), 1);
        if (action === 'toggle') {
          const item = items.find(item => item.id === Number(argument));
          item.enabled = !item.enabled;
        }
        sessionStorage.setItem(key, JSON.stringify(items));
        return true;
      }
    };
  });
  const publicDir = path.join(__dirname, '..', 'public');
  const requests = [];
  await page.route('https://balance.invalid/**', async route => {
    const file = new URL(route.request().url()).pathname;
    switch (file) {
      case '/':
        return route.fulfill({contentType: 'text/html', body: fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8')
          .replace('<script src="/app.js" defer></script>', '<script src="/offline.js" defer></script><script src="/app.js" defer></script>')});
      case '/offline.js': return route.fulfill({path: path.join(__dirname, 'offline.js'), contentType:'text/javascript'});
      case '/app.js': case '/style.css': case '/icon.svg': case '/manifest.json':
        return route.fulfill({path: path.join(publicDir, file.slice(1))});
      default:
        requests.push(file);
        return route.abort();
    }
  });
  await page.goto('https://balance.invalid/');
  await page.getByRole('heading', {name:'Сегодня в дневнике'}).waitFor();
  assert.equal(await page.locator('#authform').count(), 0);
  const tab = name => page.getByRole('button', {name, exact:true}).click();
  await tab('Питание');
  await page.locator('[data-water="250"]').click();
  await page.locator('.entry').getByText('250 мл').waitFor();
  await page.reload();
  await tab('Питание');
  await page.locator('.entry').getByText('250 мл').waitFor();
  await page.locator('[data-edit]').click();
  await page.locator('[name=ml]').fill('300');
  await page.locator('#entryform .primary').click();
  await page.locator('.entry').getByText('300 мл').waitFor();
  await tab('Настройки');
  await page.locator('#export').click();
  const original = await page.evaluate(() => window.exported);
  assert.equal(original.records.length, 1);
  assert.equal(original.records[0].payload.ml, 300);

  const imported = {date: original.records[0].date, type:'water', payload:{ml:450}};
  async function load(records, message) {
    await page.locator('#import-file').setInputFiles({
      name:'backup.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify({records}))
    });
    await page.getByRole('status').getByText(message, {exact:true}).waitFor();
  }
  await load([imported, {...imported, type:'unexpected'}], 'В копии есть запись с неверным форматом');
  await page.locator('#export').click();
  assert.equal((await page.evaluate(() => window.exported)).records.length, 1);
  await load([imported, imported], 'Импортировано записей: 2');
  await load([imported, imported], 'Новых записей нет');
  await page.locator('#export').click();
  assert.equal((await page.evaluate(() => window.exported)).records.length, 3);
  await tab('Питание');
  assert.equal(await page.locator('.entry').filter({hasText:'450 мл'}).count(), 2);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('[data-delete]').first().click();
  await page.getByRole('status').getByText('Запись удалена').waitFor();
  assert.equal(await page.locator('.entry').count(), 2);
  await tab('Напоминания');
  await page.getByText('Старое расписание', {exact:true}).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('balance.reminders.1')), null);
  await page.locator('#signalTest').click();
  await page.getByText('Сначала разреши уведомления в Android', {exact:true}).waitFor();
  await page.locator('#systemAlerts').click();
  await page.locator('#exactAlerts').click();
  await page.locator('#notifyStatus').getByText('Уведомления и точное время включены.').waitFor();
  await page.locator('#signalTest').click();
  assert.equal(await page.evaluate(() => window.testDelivered), true);
  await page.locator('[name=message]').fill('Размяться');
  await page.locator('#schedule button').click();
  const entry = page.locator('.entry').filter({hasText:'Размяться'});
  await entry.getByText('Размяться', {exact:true}).waitFor();
  await entry.getByRole('button', {name:'Пауза'}).click();
  await entry.getByText(/На паузе/).waitFor();
  await entry.locator('[data-drop]').click();
  await entry.waitFor({state:'detached'});
  await page.locator('#delay').fill('1');
  await page.locator('#remind').click();
  await page.getByText('Пора выпить воды', {exact:true}).waitFor();
  await page.evaluate(() => {
    window.pendingDestination = 'Питание';
    window.balanceOpenNotification();
  });
  await page.getByRole('heading', {name:'Питание', exact:true}).waitFor();
  await tab('Настройки');
  const goals={date:'2020-01-03',type:'settings',payload:{calories:2000,protein:100,fat:70,carbs:240,water:200,waterMax:300,steps:8000}};
  await load([{...goals,payload:{...goals.payload,waterMax:199}}], 'В копии есть запись с неверным форматом');
  await load([goals, ...[150, 200, 300, 450].map((ml, index) => ({
    date:'2020-01-0' + (index + 1), type:'water', payload:{ml}
  }))], 'Импортировано записей: 5');
  await page.locator('#export').click();
  assert.equal((await page.evaluate(() => window.exported)).records.find(row => row.type === 'settings').payload.waterMax, 300);
  await tab('Прогресс');
  await page.locator('#date').fill('2020-01-05');
  const water = page.locator('.trendgrid section').filter({has:page.getByRole('heading', {name:'Вода · мл'})});
  await water.getByRole('img', {name:/150 мл · Ниже нормы/}).waitFor();
  assert.equal(await water.locator('.limit-within').count(), 2);
  await water.getByRole('img', {name:/450 мл · Выше нормы/}).waitFor();
  await water.getByRole('img', {name:/2020-01-05 · Нет записей/}).waitFor();
  assert.equal(await water.locator('.limit-above').count(), 1);
  await tab('Настройки');
  await page.locator('[name=waterMax]').fill('');
  await page.locator('#goals button').click();
  await page.getByText('Запись сохранена', {exact:true}).waitFor();
  await tab('Прогресс');
  await water.getByRole('img', {name:/450 мл · В норме/}).waitFor();

  await tab('Настройки');
  await page.getByText('Рассчитать нормы КБЖУ', {exact:true}).click();
  const calculator = page.locator('#nutrition-preset');
  await calculator.locator('[name=weight]').fill('90');
  await calculator.locator('[name=height]').fill('180');
  await calculator.locator('[name=age]').fill('30');
  await calculator.locator('[name=sex]').selectOption('male');
  await calculator.locator('[name=activity]').selectOption('light');
  for (const [mode, min, max] of [['maintain','2590','2862'],['loss','2226','2426'],['gain','3026','3226']]) {
    const old = await page.locator('#goals [name=calories]').inputValue();
    await calculator.locator('[name=preset]').selectOption(mode);
    await calculator.getByRole('button',{name:'Рассчитать',exact:true}).click();
    assert.equal(await page.locator('#goals [name=calories]').inputValue(),old);
    await page.locator('#apply-preset').click();
    assert.equal(await page.locator('#goals [name=calories]').inputValue(),min);
    assert.equal(await page.locator('#goals [name=caloriesMax]').inputValue(),max);
  }
  assert.equal(await page.locator('#goals [name=water]').inputValue(),'200');
  assert.equal(await page.locator('#goals [name=waterMax]').inputValue(),'');
  await page.locator('#goals button').click();
  await page.getByText('Запись сохранена',{exact:true}).waitFor();
  await page.locator('#export').click();
  const settings = await page.evaluate(() => window.exported.records.filter(row => row.type === 'settings').at(-1).payload);
  assert.equal(settings.calories,3026);
  assert.equal(settings.protein,151);
  assert.equal(settings.fat,101);
  assert.equal(settings.carbs,378);
  assert.equal(settings.weight,undefined);
  await page.getByText('Рассчитать нормы КБЖУ', {exact:true}).click();
  await calculator.locator('[name=weight]').fill('50');
  await calculator.locator('[name=height]').fill('180');
  await calculator.locator('[name=age]').fill('30');
  await calculator.locator('[name=sex]').selectOption('male');
  await calculator.locator('[name=activity]').selectOption('light');
  await calculator.locator('[name=preset]').selectOption('loss');
  await calculator.getByRole('button',{name:'Рассчитать',exact:true}).click();
  await page.locator('#preset-result').getByText(/доступен при ИМТ от 25/).waitFor();
  assert.equal(await page.locator('#apply-preset').isVisible(),false);
  assert.deepEqual(requests, []);
});

