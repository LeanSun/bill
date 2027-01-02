/* ============================================================
   轻账 · Ledger — 应用逻辑
   数据：公开版不含账单明细；私人数据由 assets/boot.js 门禁后注入
         window.BILL_DATA（私有仓库 private-data.json）
   图表：本地 echarts 5.5.1，无网络依赖
   存储：localStorage 保存新增 / 修改 / 删除，不改动源文件
   ============================================================ */
(function () {
  'use strict';

  /* 资源版本：本地静态页每次发布都得换 URL，否则浏览器会拿 max-age=600
     的旧副本 —— 改了样式/脚本却在页面上看不见，多半就是这一层。 */
  var ASSET_V = '1.26.0';

  /* ---------------- 常量 ----------------
     SEED / 年份不再是脚本加载时就算好的常量：私人数据要等门禁脚本
     fetch 完私有仓库才能用。这里先空着，applyDataset() 在 init 前灌进来。 */
  var SEED = [], SEED_WEIGHTS = {}, PY_MAP = {};
  function applyDataset(d) {
    d = d || {};
    SEED = Array.isArray(d.records) ? d.records : [];
    /* 原始 xlsx 里的体重与拼音表：体重作为种子值，用户记录覆盖；拼音只服务搜索 */
    SEED_WEIGHTS = (d.weights && typeof d.weights === 'object') ? d.weights : {};
    PY_MAP = (d.pinyin && typeof d.pinyin === 'object') ? d.pinyin : {};
    /* v1.24.0：年份列表不再在这里按种子账算死。以前只扫 SEED，本地新记的 2027
       进不了 YEARS，消费日历的年份条和默认年停在 2026。改由 dataYears() 每次现算，
       这里只按今天对一次默认值（已选过则不动）。 */
    if (!state.calendarYear) state.calendarYear = new Date().getFullYear();
    if (!state.annualYear) state.annualYear = new Date().getFullYear();
  }
  /* 门禁：没连上私有仓库，这台机器上就不该出现任何一条记录。
     判断在 assets/boot.js 里同步算好，这里只读结果。 */
  var LOCKED = !(window.QZGate && window.QZGate.ok);
  var STORE_KEY = 'qingzhang.ledger.v1';
  var THEME_KEY = 'qingzhang.theme.v1';
  var CATCOLOR_KEY = 'qingzhang.catcolors.v1';
  /* v1.8.5：备份节奏。BACKUP = 上次导出 CSV 的时间，TIP = 上次提醒的时间。
     两个分开存：提醒过不代表备份过，30 天内不再重复提醒，但提醒记录只压 7 天。 */
  var BACKUP_KEY = 'qingzhang.backup.v1';
  var BACKUP_TIP_KEY = 'qingzhang.backupTip.v1';
  /* v1.10.0 #9：自动本地快照。间隔默认 7 天，首次启动只记时间不下载，
     到期后下载一份带全部账目与布局的 JSON，不覆盖用户主动导出的 CSV。 */
  var SNAP_KEY = 'qingzhang.snapshot.v1';
  var SNAP_DAYS = 7;
  var EXPENSE_CATS = ['餐饮', '日常', '交通', '服饰', '娱乐'];

  /* ---------------- 农历与法定节假日 ----------------
     农历不内置数据表：直接用 ICU 的 chinese 日历（Chromium / Safari / Firefox 都带），
     formatToParts 一次拿到「正月」「廿三」。环境不支持就整套隐藏，绝不退化成公历硬显示。
     放假安排以国务院办公厅通知为准，每年 11 月发布次年安排 —— 2024–2027 已录入，
     之后每年补 HOLI_SPANS / HOLI_FEST / MAKEUP_WORK 三张表即可。 */
  var LUNAR_FMT = null;
  try {
    if (new Intl.DateTimeFormat('zh-CN-u-ca-chinese').resolvedOptions().calendar === 'chinese') {
      LUNAR_FMT = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'long', day: 'numeric' });
    }
  } catch (e) { LUNAR_FMT = null; }
  var LUNAR_DAY = (function () {
    var cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'], a = [], i;
    for (i = 1; i <= 10; i++) a.push('初' + cn[i - 1]);
    for (i = 11; i <= 19; i++) a.push('十' + cn[i - 11]);
    a.push('二十');
    for (i = 21; i <= 29; i++) a.push('廿' + cn[i - 21]);
    a.push('三十');
    return a;
  })();
  /* [起日, 天数, 节名]，只列放假日（含调休放的工作日） */
  var HOLI_SPANS = [
    ['2024-01-01', 1, '元旦'], ['2024-02-10', 8, '春节'], ['2024-04-04', 3, '清明'],
    ['2024-05-01', 5, '劳动'], ['2024-06-10', 1, '端午'], ['2024-09-15', 3, '中秋'],
    ['2024-10-01', 7, '国庆'],
    ['2025-01-01', 1, '元旦'], ['2025-01-28', 8, '春节'], ['2025-04-04', 3, '清明'],
    ['2025-05-01', 5, '劳动'], ['2025-05-31', 3, '端午'], ['2025-10-01', 8, '国庆'],
    ['2026-01-01', 3, '元旦'], ['2026-02-15', 9, '春节'], ['2026-04-04', 3, '清明'],
    ['2026-05-01', 5, '劳动'], ['2026-06-19', 3, '端午'], ['2026-09-25', 3, '中秋'],
    ['2026-10-01', 7, '国庆'],
    ['2027-01-01', 3, '元旦'], ['2027-02-05', 9, '春节'], ['2027-04-03', 3, '清明'],
    ['2027-05-01', 5, '劳动'], ['2027-06-09', 1, '端午'], ['2027-09-15', 1, '中秋'],
    ['2027-10-01', 7, '国庆']
  ];
  /* 假期里单独改名的日子：除夕、中秋与国庆连休时的那一天 */
  var HOLI_FEST = { '2025-01-28': '除夕', '2025-10-06': '中秋', '2026-02-16': '除夕', '2027-02-05': '除夕' };
  /* 调休上班的周末：不加粉底，日号旁标「班」 */
  var MAKEUP_WORK = [
    '2024-02-04', '2024-02-18', '2024-04-07', '2024-04-28', '2024-05-11', '2024-09-14',
    '2024-09-29', '2024-10-12',
    '2025-01-26', '2025-02-08', '2025-04-27', '2025-09-28', '2025-10-11',
    '2026-01-04', '2026-02-14', '2026-02-28', '2026-05-09', '2026-09-20', '2026-10-10',
    '2027-01-31', '2027-02-14', '2027-05-08', '2027-09-26', '2027-10-09'
  ];
  var HOLI_MAP = null, WORK_MAP = null, LUNAR_CACHE = {};
  function ensureHoli() {
    if (HOLI_MAP) return;
    HOLI_MAP = {}; WORK_MAP = {};
    HOLI_SPANS.forEach(function (sp) {
      var y = Number(sp[0].slice(0, 4)), m = Number(sp[0].slice(5, 7)), d = Number(sp[0].slice(8, 10));
      for (var i = 0; i < sp[1]; i++) HOLI_MAP[dateKey(new Date(y, m - 1, d + i))] = sp[2];
    });
    Object.keys(HOLI_FEST).forEach(function (k) { if (HOLI_MAP[k]) HOLI_MAP[k] = HOLI_FEST[k]; });
    MAKEUP_WORK.forEach(function (k) { WORK_MAP[k] = true; });
  }
  function holiNameOf(k) { ensureHoli(); return HOLI_MAP[k] || ''; }
  function isMakeupWork(k) { ensureHoli(); return !!WORK_MAP[k]; }
  /* 农历文本：初一显示月名（正月 / 闰六月 / 腊月），其余显示日名 */
  function lunarOf(d) {
    if (!LUNAR_FMT) return null;
    var k = dateKey(d);
    if (k in LUNAR_CACHE) return LUNAR_CACHE[k];
    var out = null;
    try {
      var parts = LUNAR_FMT.formatToParts(d), mon = '', day = 0;
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].type === 'month') mon = parts[i].value;
        else if (parts[i].type === 'day') day = parseInt(parts[i].value, 10);
      }
      /* 十一月 / 十二月 缩成冬月 / 腊月：传统写法，也省下手机那一格的横向空间 */
      if (mon) mon = mon.replace('十一月', '冬月').replace('十二月', '腊月');
      if (mon && day >= 1 && day <= 30) out = { month: mon, day: day, text: day === 1 ? mon : LUNAR_DAY[day - 1] };
    } catch (e) { out = null; }
    LUNAR_CACHE[k] = out;
    return out;
  }
  function lunarTag(holi, makeup, lun) {
    if (makeup) return '<span class="cal-lunar is-work">班</span>';
    if (holi) return '<span class="cal-lunar is-fest">' + esc(holi) + '</span>';
    if (!lun) return '';
    return '<span class="cal-lunar">' + esc(lun.text) + '</span>';
  }
  var INCOME_CATS = ['收入'];
  var ALL_CATS = EXPENSE_CATS.concat(INCOME_CATS);
  /* 旧账里的分类名：居住 → 日常，其它 → 娱乐。归一在 normalize() 里做，
     源账单与 localStorage 里的历史记录都跟着走 */
  var CAT_RENAME = { '居住': '日常', '其它': '娱乐' };
  var WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  var WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  /* 星期牌下面那行小字。中文两字放在一块竖牌里偏空，补一行英文缩写当纹理 ——
     它不承担信息，只是让 56×62 的牌面看起来是「排过的」而不是「漏了内容」。 */
  var WEEK_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  var MONTH_CN = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
  /* echarts 用 defer 延后解析，真实可用性在 init() 里再判定 */
  var hasEcharts = false;
  /* 图表重绘模式：
     'animate' 首次入场有生长动画；
     'instant' 原地换色不重放动画（用于配色自定义等需要立刻到位的场合）；
     'theme'   v1.0.106 换肤专用：不重放入场，但颜色走 260ms 补间，
               配合 CSS 补间让 canvas 图表和板块同步柔和过渡。 */
  var RENDER_MODE = 'animate';
  /* v1.12.0: 换肤改走 View Transitions 圆形揭示；旧 rAF 逐帧插值常量已移除。 */
  /* 换肤时 ECharts 用 update 动画渐变到新配色，不重放生长入场；
     其余模式维持原样。三处 helper 集中管理，避免每个图表各写一套。 */
  function chartAnimOn()    { return RENDER_MODE !== 'instant'; }
  function chartAnimDur()   { return RENDER_MODE === 'theme' ? 0 : (RENDER_MODE === 'instant' ? 0 : 900); }
  function chartAnimUpdate()    { return RENDER_MODE === 'theme' ? 0 : (RENDER_MODE === 'instant' ? 0 : 560); }

  /* 名称归并：同一件事的多种写法收敛到一个词条，
     日历、排行、搜索、聚合全部按归并后的名字走 */
  var NOTE_ALIAS = {
    '晚饭': '晚餐', '夜饭': '晚餐',
    '午饭': '午餐', '中饭': '午餐',
    '早饭': '早餐', '早点': '早餐',
    '宵夜': '夜宵',
    '电话费': '话费', '手机费': '话费', '通信费': '话费',
    '小象超市': '超市', '盒马超市': '超市', '便利店': '超市',
    '市场': '菜市场', '买菜': '菜市场',
    '单车': '共享单车', '骑行卡': '共享单车', '骑车': '共享单车',
    '火车': '火车票', '抢票': '火车票', '高铁票': '火车票', '动车': '火车票',
    '水费': '水电费', '电费': '水电费', '天然气': '燃气',
    '房费': '房租', '租金': '房租',
    '住宿': '酒店', '民宿': '酒店',
    '可口可乐': '可乐',
    '汽水': '饮料', '冰红茶': '饮料', '绿茶': '饮料', '果汁': '饮料', '柠檬水': '饮料',
    '牛筋丸': '丸子', '鱼丸': '丸子', '牛丸': '丸子', '牛肉筋': '丸子',
    '面料包': '料包',
    '短袖退款': '短袖',
    '网盘会员': '会员', '迅雷会员': '会员', 'VPN': '会员', 'TG账号': '会员',
    'icloud': 'iCloud',
    '发红包': '红包', '妈妈生日': '生日',
    '二建教材': '教材', '魔方书籍': '书籍'
  };
  /* 反向别名：「早餐」也要能被「早饭 / zaofan」搜到 */
  var ALIAS_REV = (function () {
    var m = {};
    Object.keys(NOTE_ALIAS).forEach(function (a) {
      var k = NOTE_ALIAS[a];
      if (!m[k]) m[k] = [];
      m[k].push(a);
    });
    return m;
  })();

  /* 二级分类：一级分类下的语义细分。
     顺序即优先级——先列的子类先抢关键词，所以具体词在上、泛指词在下。
     关键词这一层刻意写宽：同义词、口语、简称、外卖平台、常见菜名都收进来，
     记一笔时写字的人不用管"标准词"是哪两个字（午饭 / 中饭 / 盒饭 都归三餐）。 */
  var SUBCATS = {
    '餐饮': [
      { name: '三餐', keys: ['早餐', '午餐', '晚餐', '夜宵', '早饭', '早点', '午饭', '中饭', '晚饭', '夜饭', '宵夜', '盒饭', '便当', '食堂', '下馆子', '聚餐', '吃饭', '包子', '馅饼', '面条', '热干面', '葱油饼', '炸鸡', '烧鸡', '鸡肉卷', 'KFC', '麦当劳', '饿了么', '美团', '火锅', '汤圆', '饺子', '馄饨', '牛排', '腊肠', '培根', '牛板筋', '豆腐', '玉米', '燕麦', '外卖', '快餐', '米线', '米粉', '螺蛳粉', '拉面', '拌面', '炒饭', '盖饭', '炒粉', '烧烤', '烤串', '炸串', '麻辣烫', '冒菜', '串串', '汉堡', '披萨', '寿司', '粥', '饼', '饭'] },
      { name: '零食', keys: ['零食', '薯片', '锅巴', '辣条', '干脆面', '饼干', '泡芙', '沙琪玛', '华夫饼', '牛角包', '面包', '面饼', '口香糖', '巧克力', '果冻', '坚果', '蟹棒', '鱼豆腐', '素肉', '手撕', '冰棍', '雪糕', '冰淇淋', '蛋糕', '蛋卷', '薯条', '爆米花', '鸡爪', '鸭脖', '瓜子', '糖果'] },
      { name: '饮料', keys: ['饮料', '可乐', '汽水', '奶茶', '咖啡', '牛奶', '果汁', '柠檬水', '冰红茶', '绿茶', '乌龙茶', '蜂蜜茶', '柠檬茶', '气泡水', '苏打水', '葡萄糖水', '菠萝啤', '格瓦斯', '奶啤', '啤酒', '酸奶', '西梅饮', '果茶', 'DHA', '矿泉水', '纯净水', '拿铁', '美式', '雪碧', '芬达', '脉动', '红牛', '水'] },
      { name: '水果', keys: ['水果', '桃子', '苹果', '香蕉', '西瓜', '橙', '葡萄', '梨', '草莓', '蓝莓', '西梅', '榴莲', '芒果', '樱桃', '车厘子', '柚子', '哈密瓜', '火龙果', '猕猴桃'] },
      { name: '超市', keys: ['超市', '菜市场', '买菜', '购物', '调料', '酱', '蘸料', '香油', '花生油', '核桃油', '白砂糖', '可可粉', '碱水面', '脱水', '底料', '料包', '鸡蛋', '面粉', '酱油', '醋', '食盐', '大米'] },
      { name: '其它', keys: [] }
    ],
    '日常': [
      { name: '房租', keys: ['房租', '物业'] },
      { name: '水电费', keys: ['水电费', '水费', '电费', '燃气', '煤气', '取暖', '采暖', '宽带', '网费', '物业费'] },
      { name: '酒店', keys: ['酒店', '民宿', '宾馆', '住宿'] },
      { name: '电子产品', keys: ['手机壳', '数据线', '电池', '鼠标垫', '手写笔', '平板', '显示器', '键盘', '鼠标', '充电', '耳机', '摄像', '补光灯', '镜头', '硬盘', '内存', '主板', '机箱', '电源', '散热', '固态', '钢化膜', '保护壳', '手柄', '连接线'] },
      { name: '家居百货', keys: ['抽纸', '卷纸', '纸巾', '毛巾', '洗衣液', '洗衣粉', '洁厕', '泡沫剂', '百洁布', '垃圾袋', '收纳', '衣架', '锅', '勺', '剪刀', '刀', '老虎钳', '指甲刀', '手套', '雨衣', '伞', '床单', '枕', '被', '床垫', '地毯', '垫', '马桶', '地漏', '填缝剂', '防油贴纸', '墙布', '除湿', '湿巾', '洗手液', '沐浴露', '洗发水', '洗面奶', '素颜霜', '面膜', '香薰', '喷雾', '口罩', '创可贴', '褪黑素', '打气筒', '胶水', '夹子', '瓶子', '盒子', '花盆', '花土', '花籽', '种子', '绿萝', '龟背竹', '君子兰', '文竹', '九里香', '鞋套', '鞋垫', '行李箱', '笔', '尺', '牙膏', '牙刷', '牙线', '护发素', '香皂', '肥皂', '柔顺剂', '拖把', '扫把', '簸箕', '抹布', '垃圾桶', '保鲜膜', '棉签', '灯泡', '插座'] },
      { name: '其它', keys: [] }
    ],
    '交通': [
      { name: '地铁', keys: ['地铁', '公交', '轨道', '轻轨'] },
      { name: '共享单车', keys: ['共享单车'] },
      { name: '火车票', keys: ['火车票', '高铁', '动车', '机票', '航班'] },
      { name: '打车', keys: ['打车', '打的', '滴滴', '网约车', '的士', '出租', '顺风车', '拼车', '停车', '过路费', '高速费', '加油', '油费', '洗车', '保养', '修车', '违章'] },
      { name: '其它', keys: [] }
    ],
    '服饰': [
      { name: '衣服', keys: ['短袖', 'T恤', '卫衣', '衬衫', '夹克', '外套', '冲锋衣', '防晒服', '雨披', '内裤', '袜', '帽', '围巾', '腰带', '背包', '吊坠', '挂件', '羽绒服', '大衣', '毛衣', '开衫', '马甲'] },
      { name: '裤子', keys: ['裤子', '短裤', '裙', '牛仔', '长裤', '运动裤'] },
      { name: '鞋', keys: ['鞋', '靴'] },
      { name: '床上用品', keys: ['床单', '枕', '被', '床垫', '毛毯', '毯', '凉席', '四件套'] },
      { name: '其它', keys: [] }
    ],
    '娱乐': [
      { name: '魔方', keys: ['魔方', '魔表', '五阶', '六七阶', '天马', '威龙', '傲速', '补件', '磁铁', '贴纸'] },
      { name: '订阅服务', keys: ['iCloud', '会员', '网盘', '迅雷', '订阅', '短信费', '短信', '彩信'] },
      { name: '话费', keys: ['话费', '流量'] },
      { name: '学习', keys: ['教材', '考试报名', '资料费', '书籍', '荧光笔', '涂卡笔', '印台', '网课', '课程', '课本', '试卷', '打印', '复印', '文具', '笔袋', '学费', '培训', '报名', '书'] },
      { name: '比赛', keys: ['比赛', '台球', '扑克', '俄挺', '单杠', '握力器'] },
      { name: '电子产品', keys: ['平板', 'RTX', 'I5', '主板', '内存条', '固态硬盘', '移动硬盘', '机箱', '电源', '散热', '摄像', '手写笔', '数据线', '鼠标垫', '电池', '补光灯', '显示器', '键盘', '手柄', '保护壳', '钢化膜', '连接线', '扎带', '修打印机'] },
      { name: '人情往来', keys: ['随礼', '红包', '生日', '妇女节', '母亲节', '一日捐', '人情'] },
      { name: '其它', keys: [] }
    ],
    '收入': [
      { name: '工资', keys: ['工资', '薪资', '薪水', '月薪', '发薪', '基本工资', '薪酬', '劳务'] },
      { name: '津贴', keys: ['津贴', '补贴', '高温费', '过节费', '过节', '饭补', '餐补', '车补', '房补', '补助'] },
      { name: '绩效', keys: ['绩效', '奖金', '年终奖', '加班费', '裁判费', '提成', '分红', '奖励', '全勤', '季度奖', '十三薪'] },
      { name: '其它', keys: ['报销', '报销款', '利息', '返现', '中奖', '收入', '转入', '收到'] }
    ]
  };
  /* 子类展示顺序照他给的清单来；自动识别的优先级走 SUBCATS 的排列，两者各管一段 */
  var SUB_ORDER = {
    '日常': ['房租', '水电费', '家居百货', '酒店', '电子产品', '其它'],
    '娱乐': ['魔方', '比赛', '电子产品', '订阅服务', '话费', '人情往来', '学习', '其它']
  };
  function subCatNames(cat) {
    var list = (SUBCATS[cat] || []).map(function (s) { return s.name; });
    var ord = SUB_ORDER[cat];
    if (!ord) return list;
    var out = ord.filter(function (n) { return list.indexOf(n) !== -1; });
    list.forEach(function (n) { if (out.indexOf(n) === -1) out.push(n); });
    return out;
  }

  /* ---------------- 状态 ---------------- */
  var state = {
    view: 'calendar',
    year: 'all',
    theme: 'light',
    /* v1.0.98：默认粒度直接是「天」。原先初始为 month，只靠 startApp 末尾的
       gotoToday() 纠正；带 #/calendar 刷新时那句会被跳过，于是同一个网址
       首次打开是今日、刷新却退回月历。把初始值坐实成 day，首帧就不会闪月历。 */
    scale: 'day',
    calMonth: { year: new Date().getFullYear(), month: new Date().getMonth() + 1 },
    anchorDate: '',
    focusDate: '',
    trendScope: 'both',
    /* v1.0.97：趋势图按范围看。'12m' = 近 12 个月（滚动），或某个年份。
       近 12 个月固定只有 12 根柱，柱顶才放得下具体数字 —— 之前一次铺
       23 个自然月，横轴挤得只剩几个刻度，柱子上更放不下数，只能靠悬浮读。 */
    trendRange: '12m',
    /* v1.8.5：对比口径。mom = 环比（上月同期），yoy = 同比（去年同月同期）。
       仅近 12 个月那档有效，年份范围本身就是跟去年同年比。 */
    trendCmp: 'mom',
    ymSum: 'expense',   /* v1.11.4 #14：年历月小计口径 */
    ymSumAuto: true,   /* v1.16.2：口径自动跟随收支筛选方向；用户点过月小计就置 false */
    calendarYear: new Date().getFullYear(),
    annualYear: new Date().getFullYear(),   /* v1.24.0 年度总结默认看今年 */
    filters: { q: '', type: 'all', category: 'all', sub: 'all', weekday: 'all', amount: 'all' },
    editingId: null,
    entryType: 'expense',
    pendingDeleteId: null,
    /* v1.0.39：刚存下的那笔。记完账最想知道「它在哪儿」，
       这里留 id + 一个到期时间戳，条目渲染时据此打上 is-new。 */
    newId: '',
    newUntil: 0,
    /* v1.15.5：支出构成默认落到「本年月度对比」—— 年份选「全部」时才切成年度对比。
       这里先写当前年；账本里若还没有这一年的记录，fillDonutYears() 回落到最新有数据的那年。 */
    donutYear: new Date().getFullYear(),
    donutMode: 'month',    /* 支出构成：金额 / 占比 / 月度 / 趋势 */
    weightYear: 'all',
    weightMode: 'daily',   /* v1.15.0：体重 明细 / 月度 */
    /* v1.23.0 随笔：当前选中日、正在看的月份、搜索词（内联编辑态在随笔模块里） */
    notesDay: '',
    notesCal: { year: new Date().getFullYear(), month: 1 },
    notesQuery: '',
    store: { added: [], edited: {}, deleted: [], weights: {}, weightCleared: [], notes: [], pay: null },
    catColors: {},
    layout: null
  };

  var charts = {};
  var trendPeekRows = [];   /* v1.11.4 #16：柱底缩写，长按读精确值 */
  /* 状态每次落盘后的回调，云同步层（assets/sync.js）靠它知道"本地改了" */
  var STORE_HOOKS = [];
  /* 数据版本：任何一次落盘 +1。「今日统计」用它判断内容是否真变了，
     没变就复用原来的 DOM，不再重播入场动画 —— 这是消除自动闪烁的关键。 */
  var storeRev = 0;
  var lastFocused = null;
  var lastTrendRows = [], lastBalanceRows = [], lastStackRows = [], lastTopRows = [], lastSideTrendRows = [];
  /* 统计与分析已合并进同一页；导航第一位是账单（日历），第二位是统计。
     v1.0.98：两处改名只动文案与顺序，data-view 值保持不变，路由和逻辑不受影响。 */
  var VIEW_META = {
    calendar: ['账单', '按年、月、周、日翻账；一打开就是今天。点格子记一笔，双击看当天明细。'],
    notes: ['随笔', '每天随手记点什么，支持图片、链接与全文搜索；跟着账本一起云同步。'],
    overview: ['统计', '收支总览与图表，汇总在同一页。'],
    cube: ['魔方', '魔方收藏、比赛记录与润滑油指南。独立数据，不进收支账。']
  };

  /* ---------------- 工具 ---------------- */
  function $(id) { return document.getElementById(id); }
  function round(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtYuan(n) {
    return '¥' + (Number(n) || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtBig(n) { return '¥' + Math.round(Number(n) || 0).toLocaleString('zh-CN'); }
  /* v1.15.5：「完整金额」。月度交叉表里不再出现 1.5k / 1.4万 这种缩写 ——
     用户要的是能一眼读出确切数。整数不带小数，有角分才补两位，一律带千位分隔符。 */
  function fmtMoney(n) {
    var v = Number(n) || 0;
    var dec = Math.abs(v % 1) > 0.005 ? 2 : 0;
    return '¥' + v.toLocaleString('zh-CN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  /* 交叉表格子里的数字：不带 ¥（13 列都带符号既重复又占宽，单位写在副标题），
     但仍要完整、带千位分隔符、有角分才补两位。 */
  function fmtNum(n) {
    var v = Number(n) || 0;
    var dec = Math.abs(v % 1) > 0.005 ? 2 : 0;
    return v.toLocaleString('zh-CN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  /* 动画中途的金额格式：必须和终态一样带千位分隔符。
     坑：之前中途用 v.toFixed(2)，它只管小数位不管分组，滚的时候是 ¥1234.56，
     一停下来恢复原文才变成 ¥1,234.56 —— 用户看到的就是「位数分隔符最后才冒出来」。
     dec 位数由目标文本决定，所以这里只负责补分隔符，不做四舍五入的取舍。 */
  function fmtGrouped(v, dec) {
    v = Number(v) || 0;
    if (!dec) return Math.round(v).toLocaleString('zh-CN');
    var neg = v < 0;
    var p = Math.abs(v).toFixed(dec).split('.');
    if (Number(p.join('.')) === 0) neg = false;   /* 别闪出 -0.00 */
    return (neg ? '-' : '') + Number(p[0]).toLocaleString('zh-CN') + '.' + p[1];
  }

  /* 最近记录条里的金额：三位数以内保留一位小数，别把 20.8 四舍五入成 21；
     上千才走整数 + 千位分隔，窄条里也放得下 */
  /* 占比文案：小于 10% 留一位小数，其余取整，避免 40.04% 这种噪音 */
  function pctText(v) {
    var x = Number(v) || 0;
    return (x < 10 ? x.toFixed(1) : String(Math.round(x))) + '%';
  }
  /* 日历格子里的金额：整数不带小数，其余保留两位，尽量省横向空间 */
  function fmtChip(n) {
    var v = Number(n) || 0;
    return Number.isInteger(v) ? String(v) : v.toFixed(2);
  }
  function fmtAxis(v) {
    var a = Math.abs(v);
    if (a >= 10000) return (v / 10000).toFixed(1) + '万';
    if (a >= 1000) return (v / 1000).toFixed(1) + 'k';
    return String(Math.round(v));
  }
  function weekLabel(s) {
    var d = new Date(String(s) + 'T00:00:00');
    return isNaN(d.getTime()) ? '' : WEEK_CN[d.getDay()];
  }
  function hex2rgb(c) {
    var h = String(c || '').trim();
    if (h.charAt(0) !== '#') return null;
    h = h.slice(1);
    if (h.length === 3) h = h.split('').map(function (x) { return x + x; }).join('');
    var n = parseInt(h.slice(0, 6), 16);
    if (isNaN(n)) return null;
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  /* 同时吃 #rrggbb 与 rgb()/rgba()：分类色板里浅色以 rgb() 形式定义 */
  function parseColor(c) {
    var h = hex2rgb(c);
    if (h) return h;
    var m = /rgba?\(([^)]+)\)/.exec(String(c || ''));
    if (!m) return null;
    var p = m[1].split(',').map(function (x) { return parseFloat(x); });
    return [p[0] | 0, p[1] | 0, p[2] | 0];
  }
  function withAlpha(color, a) {
    var rgb = parseColor(color);
    return rgb ? 'rgba(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ',' + a + ')' : color;
  }
  function mixColor(a, b, t) {
    var A = parseColor(a), B = parseColor(b);
    if (!A || !B) return a;
    var f = Math.max(0, Math.min(1, t));
    return 'rgb(' + Math.round(A[0] + (B[0] - A[0]) * f) + ',' + Math.round(A[1] + (B[1] - A[1]) * f) + ',' + Math.round(A[2] + (B[2] - A[2]) * f) + ')';
  }
  function lum(c) {
    var r = parseColor(c) || [255, 255, 255];
    return (r[0] * .299 + r[1] * .587 + r[2] * .114) / 255;
  }
  /* ---- 热力色（v1.16.1）------------------------------------------------
     色块就是筛选条上那颗按钮的颜色，不另造一套：热度 1 时原样返回分类色，
     往下退只沿 OKLab 的明度轴朝卡片底色走，彩度同步收掉 —— 色相不动，
     所以一眼认得出「这是餐饮」，深浅只说「这个月在餐饮里排第几」。
     v1.16.0 曾把明度统一钉在 0.985→0.54 的梯子上（好处是跨行能直接比深浅），
     但金色压到 0.54 就成了土褐，跟筛选条上的暖金认不出是同一色；
     用户要「配色跟筛选控件一致」，所以改成锚在分类色本身。
     输出算回 rgb()，不吃 oklch() 的浏览器支持度。 */
  function oklchOf(c) {
    var rgb = parseColor(c) || [128, 128, 128];
    function lin(v) { v = v / 255; return v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }
    var r = lin(rgb[0]), g = lin(rgb[1]), b = lin(rgb[2]);
    var l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459929 * b);
    var m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b);
    var s2 = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b);
    var L = .2104542553 * l + .7936177850 * m - .0040720468 * s2;
    var A = 1.9779984951 * l - 2.4285922050 * m + .4505937099 * s2;
    var B = .0259040371 * l + .7827717662 * m - .8086757660 * s2;
    var H = Math.atan2(B, A) * 180 / Math.PI;
    return { L: L, C: Math.sqrt(A * A + B * B), H: H < 0 ? H + 360 : H };
  }
  function oklchToRgb(L, C, H) {
    var A = C * Math.cos(H * Math.PI / 180), B = C * Math.sin(H * Math.PI / 180);
    var l = Math.pow(L + .3963377774 * A + .2158037573 * B, 3);
    var m = Math.pow(L - .1055613458 * A - .0638541728 * B, 3);
    var s2 = Math.pow(L - .0894841775 * A - 1.2914855480 * B, 3);
    var rgb = [
      4.0767416621 * l - 3.3077115913 * m + .2309699292 * s2,
      -1.2684380046 * l + 2.6097574011 * m - .3413193965 * s2,
      -.0041960863 * l - .7034186147 * m + 1.7076147010 * s2
    ].map(function (v) {
      v = v <= .0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(v, 0), 1 / 2.4) - .055;
      return Math.max(0, Math.min(255, Math.round(v * 255)));
    });
    return rgb;
  }
  function relLum(rgb) {
    var lin = rgb.map(function (v) { v = v / 255; return v <= .04045 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
    return .2126 * lin[0] + .7152 * lin[1] + .0722 * lin[2];
  }
  /* ink = { text: 正文字色, deep: 撞色字（浅色主题白、暗色主题深墨） }
     字色不看明度看对比度：黄和青在同一个 L 上的实际亮度差得远，
     用 L 判会把金色块当成浅底，深字糊在上面读不出来。 */
  function heatTint(base, r, dark, ink) {
    var o = oklchOf(base);
    var t = Math.max(0, Math.min(1, r || 0));
    /* 热度 0 就贴着卡片底色：浅色 0.985（米白）、暗色 0.30（深灰） */
    var floorL = dark ? .30 : .985;
    /* 明度走 t^.85（低值退得更快，「有一点」和「几乎没有」分得开），
       彩度不能跟着一起砍 —— 金色本身的彩度就只有 0.14，砍到三成整行就一片米黄，
       所以底数留 0.22：中段仍然看得出是金、是紫、是蓝，只有最淡那几格接近底色。 */
    var L = floorL + (o.L - floorL) * Math.pow(t, .85);
    var C = o.C * (.22 + .78 * Math.pow(t, .85));
    var fill = oklchToRgb(L, C, o.H);
    var lum = relLum(fill);
    var lText = relLum(parseColor(ink.text) || [26, 36, 51]);
    var lDeep = relLum(parseColor(ink.deep) || [255, 255, 255]);
    var cText = (Math.max(lum, lText) + .05) / (Math.min(lum, lText) + .05);
    var cDeep = (Math.max(lum, lDeep) + .05) / (Math.min(lum, lDeep) + .05);
    return {
      fill: 'rgb(' + fill.join(',') + ')',
      deep: cDeep > cText
    };
  }
  function gradV(top, bottom) {
    return new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: top }, { offset: 1, color: bottom }]);
  }
  function debounce(fn, ms) {
    var t = null;
    return function () {
      var args = arguments, self = this;
      if (t) clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  /* ---------------- 主题色板（读取 CSS 变量，跟随主题） ---------------- */
  function palette() {
    var cs = getComputedStyle(document.documentElement);
    function v(n, fb) { return (cs.getPropertyValue(n) || '').trim() || fb; }
    /* 深色底上，很暗的分类色（比如 #490033）直接铺上去几乎和背景融成一块。
       这里按亮度补一档白：色相不变，块面回来。浅色主题原样返回，
       所以自定义的那组值在两种主题里是同一种颜色，只是暗色下提亮半个档。 */
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    function adapt(c) { return dark && lum(c) < .26 ? mixColor(c, '#ffffff', .48) : c; }
    return {
      primary: v('--primary', '#4a6cf7'),
      primary2: v('--primary-2', '#6d8bff'),
      income: adapt(v('--income', '#e04a4a')),
      expense: v('--expense', '#10a06a'),
      danger: v('--danger', '#e5484d'),
      amber: v('--amber', '#f0a52a'),
      violet: v('--violet', '#8b5cf6'),
      sky: v('--sky', '#38a9e8'),
      catFood: adapt(v('--cat-food', '#f0af24')),
      catDaily: adapt(v('--cat-daily', '#490033')),
      catTravel: adapt(v('--cat-travel', '#264465')),
      catWear: adapt(v('--cat-wear', '#8b5cf6')),
      catFun: adapt(v('--cat-fun', '#00bdb0')),
      text: v('--text', '#1a2433'),
      text2: v('--text-2', '#4b586c'),
      muted: v('--muted', '#8b97a9'),
      border: v('--border', '#e6ebf2'),
      borderStrong: v('--border-strong', '#d7dfea'),
      surface: v('--surface', '#ffffff'),
      surface2: v('--surface-2', '#f8fafd'),
      surface3: v('--surface-3', '#eef2f8'),
      font: v('--font', 'sans-serif')
    };
  }
  function catColors(p) {
    return [p.catFood, p.catDaily, p.catTravel, p.catWear, p.catFun];
  }
  function catColor(p, c) {
    if (c === '收入') return p.income;
    var i = EXPENSE_CATS.indexOf(c);
    return i >= 0 ? catColors(p)[i] : p.primary;
  }
  /* 浅色分类（餐饮食物的粉、娱乐的黄）当文字色会糊，
     派生一个同色相的深色用于金额、标题与描边 */
  /* 图表填充：粉 / 黄这类浅色直接铺在白色画布上几乎看不见，
     混一档同色相深色进去，色相不变、面积感回来 */
  function catFill(p, c) {
    return lum(c) > .78 ? mixColor(c, catInk(p, c), .38) : c;
  }
  function catInk(p, c) {
    var t = document.documentElement.getAttribute('data-theme') === 'dark';
    return t ? mixColor(c, '#ffffff', .58) : mixColor(c, p.text, .56);
  }

  /* ---------------- 分类配色自定义 ----------------
     五个支出分类 + 收入，各挂一个 CSS 变量。palette() 每次都从 CSS 变量读，
     所以覆盖值只要写回 :root，图表、筛选滑块、明细条会一起换色。
     读写都走 localStorage，刷新/换设备（同浏览器）都记得。 */
  var CAT_COLOR_DEFS = [
    { key: '餐饮', name: '餐饮', css: '--cat-food', def: '#f0af24' },
    { key: '日常', name: '日常', css: '--cat-daily', def: '#490033' },
    { key: '交通', name: '交通', css: '--cat-travel', def: '#264465' },
    { key: '服饰', name: '服饰', css: '--cat-wear', def: '#8b5cf6' },
    { key: '娱乐', name: '娱乐', css: '--cat-fun', def: '#00bdb0' },
    { key: '收入', name: '收入', css: '--income', def: '#e04a4a' }
  ];
  function toHex(c) {
    var rgb = parseColor(c);
    if (!rgb) return '#000000';
    function h2(n) { n = Math.max(0, Math.min(255, n | 0)).toString(16); return n.length < 2 ? '0' + n : n; }
    return '#' + h2(rgb[0]) + h2(rgb[1]) + h2(rgb[2]);
  }
  function loadCatColors() {
    var raw = null;
    try { raw = localStorage.getItem(CATCOLOR_KEY); } catch (e) { /* noop */ }
    var m = {};
    if (raw) {
      try {
        var j = JSON.parse(raw);
        CAT_COLOR_DEFS.forEach(function (d) {
          var v = j && j[d.key];
          if (typeof v === 'string' && parseColor(v)) m[d.key] = toHex(v);
        });
      } catch (e) { /* noop */ }
    }
    state.catColors = m;
    applyCatColors();
  }
  function applyCatColors() {
    var root = document.documentElement;
    CAT_COLOR_DEFS.forEach(function (d) {
      var v = state.catColors[d.key];
      if (v) root.style.setProperty(d.css, v);
      else root.style.removeProperty(d.css);
    });
  }
  function saveCatColors() {
    try { localStorage.setItem(CATCOLOR_KEY, JSON.stringify(state.catColors)); } catch (e) { /* noop */ }
  }
  function catColorNow(key) {
    var d = CAT_COLOR_DEFS.filter(function (x) { return x.key === key; })[0];
    if (!d) return '#000000';
    if (state.catColors[key]) return state.catColors[key];
    var cs = getComputedStyle(document.documentElement);
    return toHex((cs.getPropertyValue(d.css) || '').trim() || d.def);
  }
  function setCatColor(key, hex) {
    if (!parseColor(hex)) return;
    state.catColors[key] = toHex(hex);
    applyCatColors();
    saveCatColors();
    refreshAfterColor();
  }
  /* 换色后所有依赖分类色的东西都要重画：图表、筛选滑块、明细条、总览数字 */
  function refreshAfterColor() {
    renderCharts(state.view, 'instant');
    if (state.view === 'calendar') renderBoard();
    renderKpis();
  }
  function buildColorRows() {
    var box = $('cpRows');
    if (!box) return;
    box.innerHTML = CAT_COLOR_DEFS.map(function (d, i) {
      var hex = catColorNow(d.key);
      var rgb = parseColor(hex) || [0, 0, 0];
      return '<div class="cp-row" data-cp="' + esc(d.key) + '">' +
        '<span class="cp-swatch" style="background:' + hex + '">' +
        '<input type="color" value="' + hex + '" data-cp-pick aria-label="' + esc(d.name) + '取色"></span>' +
        '<span class="cp-name">' + esc(d.name) + '</span>' +
        '<div class="cp-fields">' +
        '<label>HEX<input type="text" data-cp-hex value="' + hex + '" maxlength="7" spellcheck="false" aria-label="' + esc(d.name) + 'HEX"></label>' +
        '<label>RGB<input type="text" data-cp-rgb value="' + rgb.join(',') + '" maxlength="15" spellcheck="false" aria-label="' + esc(d.name) + 'RGB"></label>' +
        '</div></div>';
    }).join('');
    box.oninput = function (e) {
      var row = e.target.closest('[data-cp]');
      if (!row) return;
      var key = row.getAttribute('data-cp');
      var v = e.target.value.trim();
      if (e.target.hasAttribute('data-cp-pick')) {
        setCatColor(key, v);
        syncColorRow(row, key);
        return;
      }
      var rgb = null;
      if (e.target.hasAttribute('data-cp-hex')) {
        rgb = /^#?[0-9a-f]{6}$/i.test(v) ? parseColor(v.charAt(0) === '#' ? v : '#' + v) : null;
      } else {
        var p = v.split(',').map(function (x) { return parseInt(x, 10); });
        if (p.length === 3 && p.every(function (n) { return isFinite(n) && n >= 0 && n <= 255; })) rgb = p;
      }
      e.target.classList.toggle('is-bad', !rgb);
      if (!rgb) return;
      setCatColor(key, toHex('rgb(' + rgb.join(',') + ')'));
      syncColorRow(row, key);
    };
  }
  function syncColorRow(row, key) {
    var hex = catColorNow(key);
    var rgb = parseColor(hex) || [0, 0, 0];
    var sw = row.querySelector('.cp-swatch');
    if (sw) sw.style.background = hex;
    var pk = row.querySelector('[data-cp-pick]');
    if (pk) pk.value = hex;
    var hx = row.querySelector('[data-cp-hex]');
    if (hx && document.activeElement !== hx) { hx.value = hex; hx.classList.remove('is-bad'); }
    var rg = row.querySelector('[data-cp-rgb]');
    if (rg && document.activeElement !== rg) { rg.value = rgb.join(','); rg.classList.remove('is-bad'); }
  }

  /* ---------------- 数据层 ---------------- */
  function cleanWeights(w) {
    var out = {};
    if (!w || typeof w !== 'object' || Array.isArray(w)) return out;
    Object.keys(w).slice(0, 5000).forEach(function (k) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return;
      var v = Number(w[k]);
      if (isFinite(v) && v >= 20 && v <= 300) out[k] = Math.round(v * 10) / 10;
    });
    return out;
  }
  function cleanWeightCleared(a) {
    if (!Array.isArray(a)) return [];
    var out = [], seen = {};
    a.slice(0, 5000).forEach(function (k) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(k)) && !seen[k]) { seen[k] = 1; out.push(String(k)); }
    });
    return out;
  }
  /* 社保 / 报销那块的数据单独一份，跟着 store 一起上云。
     清理规则和表单一致：数字要有限、比例 0–100、报销金额 > 0、日期合法。
     rows 允许为空数组（表示还没配过），由界面回落到出厂五行。 */
  function cleanPay(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    var num = function (v, def) { var n = Number(v); return isFinite(n) ? n : def; };
    var out = {
      /* 透传结构版本：老数据 v 为空，交给 payOrDefaults 决定要不要搬家。
         这里绝不能擅自补成 2，否则旧版 base=8477 会被当成用户自定义值留住。 */
      v: Number(o.v) === 2 ? 2 : 0,
      base: num(o.base, 8476.51), wage: num(o.wage, 6400),
      subsidy: num(o.subsidy, 550), tax: num(o.tax, 8.91), unionFee: num(o.unionFee, 32),
      rows: [], reimb: []
    };
    if (Array.isArray(o.rows)) {
      o.rows.slice(0, 24).forEach(function (r) {
        if (!r || !r.name) return;
        var name = String(r.name).slice(0, 24);
        out.rows.push({
          name: name,
          p: Math.max(0, Math.min(100, num(r.p, 0))),
          c: Math.max(0, Math.min(100, num(r.c, 0))),
          r: r.r === 'yuan' || r.r === 'cent' ? r.r : (/公积金/.test(name) ? 'yuan' : 'cent')
        });
      });
    }
    if (Array.isArray(o.reimb)) {
      o.reimb.slice(0, 500).forEach(function (r) {
        if (!r) return;
        var amt = Number(r.amount);
        if (!isFinite(amt) || amt <= 0) return;
        out.reimb.push({
          id: String(r.id || ('r' + Math.random().toString(36).slice(2, 9))).slice(0, 40),
          note: String(r.note || '报销').slice(0, 40),
          amount: Math.round(amt * 100) / 100,
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.date || '')) ? String(r.date) : ''
        });
      });
    }
    return out;
  }
  function emptyStore() { return { added: [], edited: {}, deleted: [], weights: {}, weightCleared: [], notes: [], pay: null }; }
  /* 原始账单里的体重是种子值：本地没有、且没被用户主动删掉的日期才补进来。
     每次同步落盘后再跑一次，云端的快照也不会把种子值冲掉。 */
  function mergeSeedWeights() {
    var s = state.store;
    if (!s) return;
    if (!Array.isArray(s.weightCleared)) s.weightCleared = [];
    var cleared = {};
    s.weightCleared.forEach(function (k) { cleared[k] = 1; });
    Object.keys(SEED_WEIGHTS).forEach(function (k) {
      if (cleared[k] || (s.weights[k] !== undefined && s.weights[k] !== null && s.weights[k] !== '')) return;
      var v = Number(SEED_WEIGHTS[k]);
      if (isFinite(v) && v >= 20 && v <= 300) s.weights[k] = Math.round(v * 10) / 10;
    });
  }
  function shapeStore(o) {
    o = o || {};
    return {
      added: Array.isArray(o.added) ? o.added : [],
      edited: (o.edited && typeof o.edited === 'object' && !Array.isArray(o.edited)) ? o.edited : {},
      deleted: Array.isArray(o.deleted) ? o.deleted : [],
      weights: cleanWeights(o.weights),
      weightCleared: cleanWeightCleared(o.weightCleared),
      notes: cleanNotes(o.notes),
      pay: cleanPay(o.pay)
    };
  }
  /* 读：门禁没过就是空账本，本机一个键都不碰。
     门禁过了优先用密屉里解出来的那份（boot.js 已经打开）；
     明文老账只在搬家那一刻由 boot.js 读一次，之后就没了。 */
  function loadStore() {
    if (LOCKED) return emptyStore();
    var cache = window.QZ_CACHE && window.QZ_CACHE.store;
    if (cache) return shapeStore(cache);
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return emptyStore();
      return shapeStore(JSON.parse(raw));
    } catch (e) { return emptyStore(); }
  }
  /* 写：只写密文。明文那份不再落盘 —— 换台机器、换个浏览器、
     甚至同一台机器上别人打开开发者工具，都读不到东西。 */
  var vaultTimer = 0, vaultWarned = false;
  function saveStore() {
    if (LOCKED) return;
    /* 先判环境再写：断网 / 未连仓库 / 有冲突，都要让用户当场看见 */
    if (typeof checkSaveEnvironment === 'function') checkSaveEnvironment();
    storeRev++;
    for (var i = 0; i < STORE_HOOKS.length; i++) {
      try { STORE_HOOKS[i](); } catch (e) { /* 通知失败不能拖垮记账 */ }
    }
    if (vaultTimer) return;
    vaultTimer = setTimeout(function () {
      vaultTimer = 0;
      var key = window.QZ_VAULT_KEY;
      if (key && window.QZVault) {
        window.QZVault.save(key, 'ledger', state.store).then(function (ok) {
          if (ok === false && !vaultWarned) {
            vaultWarned = true;
            toast('本机离线副本保存失败（存储空间可能不足），云端同步不受影响', 'warn', { ms: 5200 });
          }
        });
      }
      try { localStorage.removeItem(STORE_KEY); } catch (e) { /* 无痕模式 */ }
      /* 同源其它标签页靠 storage 事件感知更新；密文键内容不变时不会触发，
         所以另写一个只含时间的探针键（跨标签刷新监听已放行这个 key） */
      try { localStorage.setItem('qingzhang.vault.ledger.v1.ping', String(Date.now())); } catch (e2) {}
    }, 180);
  }
  function canonNote(n) {
    var s = String(n || '').trim();
    if (!s) return s;
    return NOTE_ALIAS[s] || s;
  }
  /* 搜索：中文原名 + 别名（早饭→早餐）+ 全拼 + 首字母，一并塞进检索串。
     翻译只查 data.js 里随数据打包的字符表，离线可用。 */
  function pyOf(s) {
    return String(s || '').toLowerCase().replace(/[\u4e00-\u9fff]/g, function (c) {
      return PY_MAP[c] || '';
    }).replace(/[^a-z0-9]/g, '');
  }
  function initialsOf(s) {
    var out = '';
    String(s || '').replace(/[\u4e00-\u9fff]/g, function (c) {
      var p = PY_MAP[c] || '';
      if (p) out += p.charAt(0);
      return ' ';
    }).split(/[^a-z0-9]+/).forEach(function (w) { if (w) out += w.charAt(0); });
    return out;
  }
  var SEARCH_CACHE = Object.create(null);
  function searchBlob(r) {
    var cacheKey = [r.id, r.date, r.note, r.sub, r.category, r.raw].join('\u0001');
    var hit = SEARCH_CACHE[cacheKey];
    if (hit !== undefined) return hit;
    var parts = [];
    function add(x) { x = String(x || '').trim(); if (x && parts.indexOf(x) === -1) parts.push(x); }
    add(r.note); add(r.sub); add(r.category); add(r.raw); add(r.date);
    var canon = canonNote(r.note);
    add(canon);
    (ALIAS_REV[canon] || []).forEach(add);
    var py = [], ini = [];
    parts.forEach(function (x) {
      var a = pyOf(x), b = initialsOf(x);
      if (a) py.push(a);
      if (b) ini.push(b);
    });
    var text = (parts.join(' ') + ' ' + py.join(' ') + ' ' + ini.join(' ')).toLowerCase();
    SEARCH_CACHE[cacheKey] = text;
    return text;
  }
  /* 搜索语法：空格分词（AND）、!排除、>100 / >=100 / <50 / <=50 金额比较。
     每段仍走 searchBlob（中文 / 别名 / 全拼 / 首字母 / 日期），金额按绝对值，
     与现有的「小额 / 中额 / 大额」档位口径一致。 */
  function cleanTerm(s) { return String(s || '').toLowerCase().replace(/[\s'’"-]/g, ''); }
  function parseQuery(raw) {
    var s = String(raw || '').trim();
    if (!s) return null;
    var inc = [], exc = [], amt = [], re = /(>=|<=|>|<|!)?([^\s!<>]+)/g, m;
    while ((m = re.exec(s))) {
      var op = m[1] || '', v = m[2];
      if ((op === '>' || op === '>=' || op === '<' || op === '<=') && /^\d+(?:\.\d+)?$/.test(v)) {
        amt.push({ op: op, v: Number(v) });
      } else if (op === '!') {
        var x = cleanTerm(v); if (x) exc.push(x);
      } else {
        var c = cleanTerm(op + v); if (c) inc.push(c);
      }
    }
    return (inc.length || exc.length || amt.length) ? { inc: inc, exc: exc, amt: amt } : null;
  }
  var PARSED_QUERY = { raw: null, val: null };
  function parsedQuery() {
    var raw = String((state.filters && state.filters.q) || '');
    if (PARSED_QUERY.raw !== raw) {
      PARSED_QUERY.raw = raw;
      PARSED_QUERY.val = parseQuery(raw);
    }
    return PARSED_QUERY.val;
  }
  function matchQuery(r, q) {
    var blob = searchBlob(r).replace(/[\s'’"-]/g, ''), i, t;
    for (i = 0; i < q.inc.length; i++) if (blob.indexOf(q.inc[i]) === -1) return false;
    for (i = 0; i < q.exc.length; i++) if (blob.indexOf(q.exc[i]) !== -1) return false;
    if (q.amt.length) {
      var a = Math.abs(Number(r.amount) || 0);
      for (i = 0; i < q.amt.length; i++) {
        t = q.amt[i];
        if (t.op === '>' && !(a > t.v)) return false;
        if (t.op === '>=' && !(a >= t.v)) return false;
        if (t.op === '<' && !(a < t.v)) return false;
        if (t.op === '<=' && !(a <= t.v)) return false;
      }
    }
    return true;
  }
  /* 口语 → 标准词。NOTE_ALIAS 是双向可用的：
     归一账目名目用它，反向识别也用它 —— 写"午饭"先被翻成"午餐"再匹配，
     于是"三餐"这一类的同义词不用在 SUBCATS 里重复维护一遍 */
  function expandText(s) {
    var t = String(s || '');
    Object.keys(NOTE_ALIAS).forEach(function (k) {
      if (t.indexOf(k) !== -1) t += ' ' + NOTE_ALIAS[k];
    });
    return t;
  }
  /* 关键词归属：命中第一个子类的关键词即归入该子类，全不中则落「其它」 */
  /* 关键词命中：命中就返回那一档的子类名，没命中返回空串。
     刻意不编一个"最像"的答案 —— 留空时的兜底交给 guessSub 明确说清。 */
  function guessSubHit(cat, note) {
    var list = SUBCATS[cat] || [];
    var s = expandText(note);
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item.keys.length) continue;
      for (var k = 0; k < item.keys.length; k++) {
        if (s.indexOf(item.keys[k]) !== -1) return item.name;
      }
    }
    return '';
  }
  /* 落库兜底：认不出就归「其它」；没有「其它」这档的分类落到第一档
     （餐饮 → 三餐、日常 → 房租），不再拿列表最后一项去硬凑一个结论。 */
  function guessSub(cat, note) {
    var hit = guessSubHit(cat, note);
    if (hit) return hit;
    var list = SUBCATS[cat] || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].name === '其它' || list[i].name === '其他') return list[i].name;
    }
    return list.length ? list[0].name : '其它';
  }

  /* 内容 → 一级分类。两条线索按顺序用：
     ① 你自己记过的同一个名目，按历史里归到最多的那一类（最贴近你的习惯）；
     ② 没有历史就走关键词：谁的子类关键词命中最长，就归谁。
     都没中返回空串 —— 空串表示「没把握」，表单保持用户当前的选择不动。 */
  var HINT_MAP = null, HINT_REV = -1;
  function hintMap() {
    if (HINT_MAP && HINT_REV === storeRev) return HINT_MAP;
    var m = Object.create(null);
    allRecords().forEach(function (r) {
      var k = r.note;
      if (!k) return;
      var slot = m[k] || (m[k] = Object.create(null));
      var c = r.type === 'income' ? '收入' : r.category;
      slot[c] = (slot[c] || 0) + 1;
    });
    Object.keys(m).forEach(function (k) {
      var slot = m[k], best = '', bestN = 0;
      Object.keys(slot).forEach(function (c) { if (slot[c] > bestN) { bestN = slot[c]; best = c; } });
      m[k] = best;
    });
    HINT_MAP = m;
    HINT_REV = storeRev;
    return m;
  }
  /* v1.10.0 #4：按当前分类统计历史备注频次，取前五条做成候选 chip。
     只统计已存的账目；收入分类单独算，不混进支出。 */
  function noteSuggestions(cat) {
    var count = Object.create(null);
    allRecords().forEach(function (r) {
      if (!r.note) return;
      var c = r.type === 'income' ? '收入' : r.category;
      if (c !== cat) return;
      count[r.note] = (count[r.note] || 0) + 1;
    });
    return Object.keys(count).sort(function (a, b) {
      return count[b] - count[a] || a.localeCompare(b, 'zh-CN');
    }).slice(0, 5);
  }
  function renderNoteSugs() {
    var box = $('noteSugs'), sel = $('fCategory');
    if (!box || !sel) return;
    var list = noteSuggestions(sel.value || '餐饮');
    if (!list.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = list.map(function (n) {
      return '<button type="button" class="note-sug" data-note="' + esc(n) +
        '" title="填入「' + esc(n) + '」">' + esc(n) + '</button>';
    }).join('');
  }
  /* 最长关键词命中：在给定的一级分类集合里，谁命中的关键词最长就归谁 */
  function matchCat(s2, cats) {
    var best = '', bestLen = 0;
    cats.forEach(function (cat) {
      (SUBCATS[cat] || []).forEach(function (item) {
        for (var i = 0; i < item.keys.length; i++) {
          var k = item.keys[i];
          if (k && k.length > bestLen && s2.indexOf(k) !== -1) { bestLen = k.length; best = cat; }
        }
      });
    });
    return { cat: best, len: bestLen };
  }
  /* 内容 → 收支方向 + 分类，一次算完。
     支出表和收入表各算一遍，谁的关键词更长就听谁的；平手时按支出走
     （"红包"这种两边都沾的词，默认仍是花出去的）。
     命中收入词就顺手把表单切到收入 —— 写"工资 / 津贴 / 报销"不用先点类型。 */
  function guessEntry(text) {
    var raw = String(text || '').trim();
    if (!raw) return null;
    var known = hintMap()[raw];
    if (known) return { type: known === '收入' ? 'income' : 'expense', cat: known };
    var s2 = expandText(raw);
    var inc = matchCat(s2, INCOME_CATS), exp = matchCat(s2, EXPENSE_CATS);
    if (inc.cat && inc.len >= exp.len) return { type: 'income', cat: inc.cat };
    if (exp.cat) return { type: 'expense', cat: exp.cat };
    return null;
  }
  /* v1.0.95：normalize 记忆化。
     CPU profile 里它是拖拽卡顿的最大一笔（4 倍降速下 350ms，占全部脚本时间
     三分之一）—— 每次重绘都要把 500 多条记录重新走一遍正则、键拷贝、
     子类关键词匹配。记录对象在 store 里是稳定的引用，所以按对象缓存，
     在键上记下几个原始字段，字段一改就重算。 */
  var NORM_CACHE = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function normKey(r) {
    return [r.date, r.amount, r.type, r.category, r.note, r.sub === undefined ? '' : r.sub].join('\u0001');
  }
  function normalize(r) {
    var key = null;
    if (NORM_CACHE && r && typeof r === 'object') {
      key = normKey(r);
      var hit = NORM_CACHE.get(r);
      if (hit && hit.key === key) return hit.out;
    }
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(r.date || ''));
    var o = {};
    for (var k in r) if (Object.prototype.hasOwnProperty.call(r, k)) o[k] = r[k];
    o.amount = round(r.amount);
    if (m) { o.year = Number(m[1]); o.month = Number(m[2]); }
    else { o.year = Number(r.year) || 0; o.month = Number(r.month) || 0; }
    o.type = r.type === 'income' ? 'income' : 'expense';
    var rawCat = String(r.category || '娱乐');
    o.category = CAT_RENAME[rawCat] || rawCat;
    /* 原样保留用户输入的名目；别名只用于搜索 / 分类，不改存下来的字 */
    o.note = String(r.note == null ? '' : r.note).trim() || (o.type === 'income' ? '收入' : o.category);
    /* 手选了子类就用手选的，否则按名字自动识别——旧账没有 sub 字段，自动走识别 */
    o.subExplicit = !!(r.sub && subCatNames(o.category).indexOf(r.sub) !== -1);
    o.sub = o.subExplicit ? r.sub : guessSub(o.category, o.note);
    if (NORM_CACHE && key !== null) NORM_CACHE.set(r, { key: key, out: o });
    return o;
  }
  function allRecords() {
    var del = {};
    state.store.deleted.forEach(function (id) { del[id] = true; });
    var ed = state.store.edited;
    var out = [];
    SEED.forEach(function (r) { if (!del[r.id]) out.push(normalize(ed[r.id] || r)); });
    state.store.added.forEach(function (r) { if (!del[r.id]) out.push(normalize(ed[r.id] || r)); });
    return out;
  }
  /* 总览 / KPI / 图表口径：2024-07 之前的支出不参与统计。
     只挡支出，收入照旧；日历明细仍走 allRecords()，那条线上的老账一笔不少。 */
  var STATS_FROM = '2024-07-01';
  function inStatsScope(r) {
    return !(r.type === 'expense' && String(r.date) < STATS_FROM);
  }
  function scopeRecords() {
    var list = allRecords().filter(inStatsScope);
    if (state.year === 'all') return list;
    var y = Number(state.year);
    return list.filter(function (r) { return r.year === y; });
  }
  /* v1.24.0：年份列表每次现算 —— 种子账 + 本地新增/编辑后的全部记录，再并上今年。
     以前 YEARS 只在启动时扫一遍 SEED，2027 年新记的账进不了年份条：
     消费日历、支出构成的年份按钮与默认年都停在 2026。*/
  function dataYears(withCurrent) {
    var m = {}, curY = new Date().getFullYear();
    allRecords().forEach(function (r) {
      var y = Number(r.year);
      if (y > 1900) m[y] = true;
    });
    if (withCurrent !== false) m[curY] = true;
    return Object.keys(m).map(Number).sort(function (a, b) { return a - b; });
  }
  function sortedDesc(records) {
    return records.slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return a.id < b.id ? 1 : -1;
    });
  }

  /* ---------------- 聚合 ---------------- */
  function buildMonthKeys(records) {
    if (!records.length) return [];
    var min = Infinity, max = -Infinity;
    records.forEach(function (r) {
      var k = r.year * 12 + r.month;
      if (k < min) min = k;
      if (k > max) max = k;
    });
    if (max - min > 120) min = max - 120;
    var keys = [];
    for (var k = min; k <= max; k++) {
      var y = Math.floor((k - 1) / 12), m = ((k - 1) % 12) + 1;
      keys.push({ key: k, year: y, month: m, label: String(y).slice(2) + '/' + pad2(m) });
    }
    return keys;
  }
  function monthlyAgg(records) {
    var map = {};
    records.forEach(function (r) {
      var k = r.year * 12 + r.month;
      if (!map[k]) map[k] = { income: 0, expense: 0, byCat: {} };
      var e = map[k];
      if (r.type === 'income') e.income += r.amount; else e.expense += r.amount;
      e.byCat[r.category] = (e.byCat[r.category] || 0) + r.amount;
    });
    return buildMonthKeys(records).map(function (k) {
      var e = map[k.key] || { income: 0, expense: 0, byCat: {} };
      return {
        key: k.key, year: k.year, month: k.month, label: k.label,
        income: round(e.income), expense: round(e.expense),
        balance: round(e.income - e.expense), byCat: e.byCat
      };
    });
  }
  function cumulative(rows) {
    var acc = 0;
    return rows.map(function (r) { acc += r.balance; return round(acc); });
  }
  function catTotals(records) {
    var map = {};
    EXPENSE_CATS.forEach(function (c) { map[c] = 0; });
    records.forEach(function (r) {
      if (r.type !== 'expense') return;
      map[r.category] = (map[r.category] || 0) + r.amount;
    });
    return EXPENSE_CATS.map(function (c) { return { name: c, value: round(map[c] || 0) }; });
  }
  function topItems(records, n) {
    var map = {}, cats = {};
    records.forEach(function (r) {
      if (r.type !== 'expense') return;
      var k = r.note || r.category;
      map[k] = (map[k] || 0) + r.amount;
      if (!cats[k]) cats[k] = r.category;
    });
    return Object.keys(map).map(function (name) { return { name: name, value: round(map[name]), category: cats[name] }; })
      .sort(function (a, b) { return b.value - a.value; }).slice(0, n);
  }
  /* #7 异常消费：同分类近 6 个月的单笔均值 ×2.5 当阈值。
     样本少于 3 笔不判，避免新分类误报。 */
  function anomalyMap(records) {
    var byCat = {}, now = new Date(), cut = dateKey(new Date(now.getFullYear(), now.getMonth() - 5, 1));
    records.forEach(function (r) {
      if (r.type !== 'expense' || !r.date || r.date < cut) return;
      var c = r.category || '其它';
      if (!byCat[c]) byCat[c] = [];
      byCat[c].push({ amount: r.amount, month: String(r.date).slice(0, 7) });
    });
    var out = {};
    Object.keys(byCat).forEach(function (c) {
      var a = byCat[c];
      if (a.length < 3) return;
      var sum = 0;
      a.forEach(function (x) { sum += x.amount; });
      out[c] = { th: (sum / a.length) * 2.5, fixed: fixedBands(a) };
    });
    return out;
  }

  /* v1.9.0：房租 / 水电费 / 宽带这种「每月一次、金额差不多」的周期账单，
     拿单笔均值去比只会月月报高消费 —— 它本来就每月这么大。这里按金额聚簇：
     一个簇同时满足「覆盖 ≥3 个月」「每月不超过 1.5 笔」「簇内极差 <40%」，
     就当作固定支出，落在区间里的那一笔不参与异常判定；某个月明显涨了
     （比如房租续租涨价），它自己会自成一簇、覆盖不到 3 个月，照样会报。 */
  function fixedBands(list) {
    var sorted = list.slice().sort(function (x, y) { return x.amount - y.amount; });
    var bands = [], i = 0;
    while (i < sorted.length) {
      var base = sorted[i].amount, j = i, months = {};
      while (j < sorted.length && sorted[j].amount <= base * 1.4) {
        months[sorted[j].month] = (months[sorted[j].month] || 0) + 1;
        j++;
      }
      var nM = Object.keys(months).length;
      if (nM >= 3 && (j - i) / nM <= 1.5) {
        bands.push({ lo: base * 0.98, hi: sorted[j - 1].amount * 1.02 });
      }
      i = j;
    }
    return bands;
  }
  /* v1.8.5：异常分两级。原来只有"超了/没超"，一笔 3 倍均值和一笔 12 倍均值
     长得一模一样，真出大额时反而看不出轻重。
       1 级（≥均值×2.5）：单感叹号，红底白字；
       2 级（≥均值×4）  ：双感叹号 + 更深的红 + 一圈微光。
     amap 里存的是 { th: 均值×2.5, fixed: 固定支出区间 }，所以 2 级阈值 = th × 1.6（4 / 2.5）。 */
  function anomalyLevel(r, amap) {
    if (r.type !== 'expense') return 0;
    var m = amap[r.category || '其它'];
    if (!m) return 0;
    /* 落在固定支出区间里的先放行，再看阈值 */
    var f = m.fixed;
    for (var i = 0; f && i < f.length; i++) {
      if (r.amount >= f[i].lo && r.amount <= f[i].hi) return 0;
    }
    if (!(r.amount >= m.th)) return 0;
    return r.amount >= m.th * 1.6 ? 2 : 1;
  }
  function isAnomaly(r, amap) {
    return anomalyLevel(r, amap) > 0;
  }
  /* v1.12.6：异常不再用感叹号徽标。原来 1 级 12px、2 级 16px 的红底白字圆点，
     塞进 20~36px 的小胶囊里比正文还大，把「晚餐」挤掉半截。视觉改成「胶囊
     自己的红描边 / 浅红呼吸」（见 CSS .cal-item.is-anomaly），这里只留分级
     与读屏文案：warnClass 拼类名，warnText 拼无障碍文本，几处调用共用一套说法。 */
  function warnText(lv) {
    if (!lv) return '';
    return lv >= 2 ? '远高于这类平时水平（约 4 倍以上）' : '高于这类平时水平';
  }
  function warnClass(lv) {
    return lv >= 2 ? ' is-anomaly is-severe' : (lv ? ' is-anomaly' : '');
  }
  function calendarData(year) {
    var map = {}, cnt = {};
    allRecords().forEach(function (r) {
      if (r.type !== 'expense' || r.year !== year) return;
      map[r.date] = (map[r.date] || 0) + r.amount;
      cnt[r.date] = (cnt[r.date] || 0) + 1;
    });
    return Object.keys(map).map(function (d) { return [d, round(map[d]), cnt[d] || 0]; });
  }
  /* ---------------- 日历作用域：月 / 周 / 天 / 年 ---------------- */
  function startOfWeek(d) {
    var x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }
  function anchorDate() {
    var s = state.anchorDate;
    if (s) {
      var d = new Date(s + 'T00:00:00');
      if (!isNaN(d.getTime())) return d;
    }
    return new Date(state.calMonth.year, state.calMonth.month - 1, 1);
  }
  function setAnchor(d) {
    var prev = anchorDate().getTime(), next = d.getTime();
    state.anchorDate = dateKey(d);
    state.calMonth = { year: d.getFullYear(), month: d.getMonth() + 1 };
    /* 跨月 / 跨年跳转不是硬切：给重绘后的网格补一段短促的滑入。
       相邻日的 soft 动画已经够顺，这里只处理「两天不相邻」的跳。 */
    if (Math.abs(next - prev) > 20 * 86400000) {
      var dir = next > prev ? 'next' : 'prev';
      setTimeout(function () {
        var el = $('calGrid') || $('calWeekGrid') || $('calDayBoard') || $('calYearBoard');
        if (!el) return;
        el.classList.remove('cal-jump-next', 'cal-jump-prev');
        void el.offsetWidth;
        el.classList.add('cal-jump-' + dir);
        setTimeout(function () { el.classList.remove('cal-jump-next', 'cal-jump-prev'); }, 560);
      }, 0);
    }
  }
  function rangeBounds() {
    var d = anchorDate();
    if (state.scale === 'day') return { from: d, to: d };
    if (state.scale === 'week') {
      var s = startOfWeek(d), e = new Date(s);
      e.setDate(e.getDate() + 6);
      return { from: s, to: e };
    }
    if (state.scale === 'year') {
      var y = state.calMonth.year;
      return { from: new Date(y, 0, 1), to: new Date(y, 11, 31) };
    }
    var cy = state.calMonth.year, cm = state.calMonth.month;
    return { from: new Date(cy, cm - 1, 1), to: new Date(cy, cm, 0) };
  }
  function rangeRecords() {
    var b = rangeBounds(), f = dateKey(b.from), t = dateKey(b.to);
    return allRecords().filter(function (r) { return r.date >= f && r.date <= t; });
  }
  /* v1.9.1：当前粒度的「单位数」，给筛选栏那个平均值做分母。
     年 → 已经过去的月数（当年看到 11 月就是 11），月 / 周 → 已经过去的天数。
     分母按日历走、不跟筛选走：筛成「餐饮」时分子只剩餐饮，摊的仍是同一段时间；
     若分母也跟着缩水，平均值反而会被抬高。整段都在未来时返回 0（不显示）。 */
  function periodSpan() {
    var b = rangeBounds(), now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var end = b.to < today ? b.to : today;
    if (end < b.from) return 0;
    if (state.scale === 'year') {
      return (end.getFullYear() - b.from.getFullYear()) * 12 + (end.getMonth() - b.from.getMonth()) + 1;
    }
    return Math.round((end - b.from) / 86400000) + 1;
  }
  /* 整月全量：月份条统计与子类笔数用 */
  function monthRecords() {
    var y = state.calMonth.year, m = state.calMonth.month;
    return allRecords().filter(function (r) { return r.year === y && r.month === m; });
  }
  /* 收支 / 星期 / 金额 / 搜索：与分类无关的那一半筛选。
     子类按钮上的笔数和右侧金额 chip 都要按这一层算，口径才和棋盘一致。 */
  function matchCore(r) {
    var f = state.filters;
    var pq = parsedQuery();
    var wd = f.weekday;
    if (f.type !== 'all' && r.type !== f.type) return false;
    /* 星期：数字来自图表点击（0=周一），workday / weekend 来自新增的分段控件 */
    var d = new Date(r.date + 'T00:00:00');
    if (wd && wd !== 'all') {
      var dow = isNaN(d.getTime()) ? -1 : (d.getDay() + 6) % 7;
      if (wd === 'workday' && !(dow >= 0 && dow < 5)) return false;
      else if (wd === 'weekend' && dow < 5) return false;
      else if (/^\d+$/.test(String(wd)) && dow !== Number(wd)) return false;
    }
    /* 金额档位 */
    if (f.amount && f.amount !== 'all') {
      var a = Math.abs(Number(r.amount) || 0);
      if (f.amount === 'small' && a > 20) return false;
      if (f.amount === 'mid' && (a <= 20 || a >= 100)) return false;
      if (f.amount === 'large' && a < 100) return false;
    }
    if (pq && !matchQuery(r, pq)) return false;
    return true;
  }
  function matchFilters(r) {
    if (!matchCore(r)) return false;
    var f = state.filters;
    if (f.category !== 'all' && r.category !== f.category) return false;
    if (f.sub !== 'all' && r.sub !== f.sub) return false;
    return true;
  }
  function boardRecords() {
    return sortedDesc(rangeRecords().filter(matchFilters));
  }
  function filtersActive() {
    var f = state.filters;
    return f.category !== 'all' || f.sub !== 'all' || f.type !== 'all' ||
      (f.weekday !== 'all' && f.weekday !== '') || !!f.q.trim() ||
      (f.amount && f.amount !== 'all');
  }
  /* 当前筛选下命中最多（并列取最近）的年月，用于点击图表跳转后落在有数据的月份 */
  function bestMonthForFilters() {
    var counts = {}, best = null, bestN = 0;
    scopeRecords().forEach(function (r) {
      if (!matchFilters(r)) return;
      var key = r.year * 100 + r.month;
      counts[key] = (counts[key] || 0) + 1;
      var n = counts[key];
      if (n > bestN || (n === bestN && best && key > best.key)) {
        bestN = n; best = { year: r.year, month: r.month, key: key };
      }
    });
    return best;
  }

  /* ---------------- ECharts 公共配置 ---------------- */
  function tooltipCommon(p, extra) {
    return Object.assign({
      backgroundColor: p.surface,
      borderColor: p.border,
      borderWidth: 1,
      padding: [10, 13],
      /* v1.0.41：所有图表 tooltip 统一浮在光标上方，居中且不遮住数据点 */
      position: function (pt, params, dom, rect, size) {
        var w = size.contentSize[0], h = size.contentSize[1];
        return [Math.min(Math.max(pt[0] - w / 2, 6), Math.max(6, size.viewSize[0] - w - 6)),
                Math.max(6, pt[1] - h - 16)];
      },
      textStyle: { color: p.text, fontSize: 12, fontFamily: p.font },
      extraCssText: 'border-radius:10px;box-shadow:0 14px 38px -14px rgba(20,32,62,.4);'
    }, extra || {});
  }
  function catAxis(p, data, extra) {
    return Object.assign({
      type: 'category', data: data, boundaryGap: true,
      axisLine: { lineStyle: { color: p.border } }, axisTick: { show: false },
      axisLabel: { color: p.muted, fontSize: 10.5, fontFamily: p.font },
      splitLine: { show: false }
    }, extra || {});
  }
  function valAxis(p, extra) {
    return Object.assign({
      type: 'value',
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: p.muted, fontSize: 10.5, fontFamily: p.font, formatter: fmtAxis },
      splitLine: { lineStyle: { color: p.border, type: 'dashed' } }
    }, extra || {});
  }
  function baseOption(p) {
    /* instant 模式下把动画时长压到 0：主题切换时原地换色，
       不会重放"虚线生长 / 柱子从零长起"那套入场动画，
       也就不会配合圆形转场出现闪烁 */
    var anim = chartAnimOn();
    return {
      backgroundColor: 'transparent',
      animation: anim,
      animationDuration: chartAnimDur(),
      animationDurationUpdate: chartAnimUpdate(),
      animationEasing: 'cubicOut',
      animationEasingUpdate: 'cubicOut',
      textStyle: { fontFamily: p.font }
    };
  }
  function labelInterval(id, count, pxPerLabel) {
    var el = $(id);
    var w = (el && el.offsetWidth) || 900;
    var maxLabels = Math.max(3, Math.floor(w / pxPerLabel));
    return Math.max(0, Math.ceil(count / maxLabels) - 1);
  }
  function getChart(id) {
    var el = $(id);
    if (!el) return null;
    if (charts[id]) return charts[id];
    if (el.offsetWidth === 0 || el.offsetHeight === 0) return null;
    charts[id] = echarts.init(el, null, { renderer: 'canvas' });
    return charts[id];
  }
  function setOpt(id, option) {
    if (!hasEcharts) return;
    var c = getChart(id);
    if (!c) return;
    /* v1.0.106：换肤用 merge 更新（notMerge=false），ECharts 才会在旧系列上
       把颜色补间到新配色；其它模式仍全量替换，保证数据结构干净。 */
    var isTheme = RENDER_MODE === 'theme';
    c.setOption(option, !isTheme);
    /* instant 重绘后同步刷新画布（配色自定义需要立刻到位） */
    if (RENDER_MODE === 'instant') {
      var zr = c.getZr && c.getZr();
      if (zr && typeof zr.refreshImmediately === 'function') zr.refreshImmediately();
    }
  }
  function resizeAll() {
    Object.keys(charts).forEach(function (id) { if (charts[id]) charts[id].resize(); });
    fitDaySide();
  }
  window.addEventListener('resize', debounce(resizeAll, 160));
  function bindClick(id, handler) {
    if (!hasEcharts) return;
    var c = charts[id];
    if (!c) return;
    c.off('click');
    c.on('click', handler);
  }
  /* 笛卡尔类图表（含面积/堆叠，echarts 自身命中会被面积层吞掉）：
     在容器层按点击 x 像素映射到类目下标，稳定可靠。 */
  function bindAxisClick(id, onIndex) {
    var el = $(id);
    if (!el || !hasEcharts) return;
    if (el.__axisBound) return;
    el.__axisBound = true;
    el.addEventListener('click', function (e) {
      var c = charts[id];
      if (!c) return;
      var rect = el.getBoundingClientRect();
      var x = e.clientX - rect.left, y = e.clientY - rect.top;
      if (c.containPixel && !c.containPixel({ gridIndex: 0 }, [x, y])) return;
      var v = c.convertFromPixel({ xAxisIndex: 0 }, x);
      if (typeof v !== 'number' || isNaN(v)) return;
      var idx = Math.round(v);
      if (idx < 0) return;
      onIndex(idx);
    });
  }

  function syncFilterUI() {
    var f = state.filters;
    if ($('searchInput')) $('searchInput').value = f.q;
    setSegActive($('typeSeg'), 'data-type', f.type);
    setSegActive($('amountSeg'), 'data-amount', f.amount || 'all');
    var ws = $('weekdaySeg');
    if (ws) {
      var numericWd = /^\d+$/.test(String(f.weekday));
      setSegActive(ws, 'data-weekday', numericWd ? 'all' : (f.weekday || 'all'));
      ws.classList.toggle('is-custom', numericWd);
      if (numericWd) Array.prototype.forEach.call(ws.querySelectorAll('button'), function (b) { b.classList.remove('is-active'); });
    }
    syncChips();
    syncCalLegend();
  }
  function setCalMonth(y, m) {
    state.calMonth = { year: Number(y), month: Number(m) };
    state.anchorDate = '';
    state.focusDate = '';
    renderBoard();
    renderCharts(state.view);
  }
  /* 月份条上的左右箭头：按当前粒度走一步（月 / 周 / 天 / 年） */
  function shiftCalStep(dir) {
    if (state.scale === 'year') {
      state.calMonth = { year: state.calMonth.year + dir, month: state.calMonth.month };
      state.anchorDate = '';
    } else if (state.scale === 'week' || state.scale === 'day') {
      var d = anchorDate();
      d.setDate(d.getDate() + (state.scale === 'week' ? 7 : 1) * dir);
      setAnchor(d);
    } else {
      var y = state.calMonth.year, m = state.calMonth.month + dir;
      if (m < 1) { m = 12; y -= 1; }
      else if (m > 12) { m = 1; y += 1; }
      state.calMonth = { year: y, month: m };
      state.anchorDate = '';
    }
    state.focusDate = '';
    renderBoard();
    renderCharts('calendar');
  }
  function jumpToDetail(opts) {
    opts = opts || {};
    if (opts.reset) state.filters = { q: '', type: 'all', category: 'all', sub: 'all', weekday: 'all', amount: 'all' };
    if (opts.category !== undefined) state.filters.category = opts.category;
    if (opts.sub !== undefined) state.filters.sub = opts.sub;
    if (opts.type !== undefined) state.filters.type = opts.type;
    if (state.filters.type === 'expense' && state.filters.category === '收入') state.filters.category = 'all';
    if (opts.weekday !== undefined) state.filters.weekday = opts.weekday;
    if (opts.q !== undefined) state.filters.q = opts.q;
    /* 图表点进来默认看月：跳转要一眼看到整段时间，细粒度留给用户自己切 */
    state.scale = opts.scale || 'month';
    if (opts.year !== undefined && opts.month !== undefined) {
      state.calMonth = { year: Number(opts.year), month: Number(opts.month) };
      state.anchorDate = '';
    }
    state.focusDate = opts.date || '';
    if (opts.date) {
      var m = /^(\d{4})-(\d{2})-\d{2}$/.exec(opts.date);
      if (m) {
        state.calMonth = { year: Number(m[1]), month: Number(m[2]) };
        state.anchorDate = opts.date;
      }
    }
    // 仅按分类/关键词/周几跳转时，落到命中最多（并列取最近）的月份，
    // 避免当前月没有该类数据导致日历一片空白
    var explicitTime = (opts.year !== undefined && opts.month !== undefined) || !!opts.date;
    if (!explicitTime && filtersActive()) {
      var curHas = monthRecords().some(matchFilters);
      if (!curHas) {
        var bm = bestMonthForFilters();
        if (bm) { state.calMonth = { year: bm.year, month: bm.month }; state.anchorDate = ''; }
      }
    }
    syncFilterUI();
    setScaleActive(state.scale);
    if (state.view !== 'calendar') setView('calendar');
    renderBoard();
    renderCharts('calendar');
    var label = opts.label || (opts.sub && opts.sub !== 'all' ? '已筛选：' + opts.sub :
      opts.category && opts.category !== 'all' ? '已筛选：' + opts.category :
        opts.q ? '已搜索：' + opts.q :
          opts.date ? '已定位：' + opts.date :
            (opts.year !== undefined ? '已跳转：' + opts.year + '年' + opts.month + '月' : '已打开账单'));
    toast(label, 'info');
  }
  /* 单日直达：分析页热力图 / 月视图「还有 N 笔」都走这里 */
  function jumpToDay(key) {
    var m = /^(\d{4})-(\d{2})/.exec(key);
    if (!m) return;
    state.scale = 'day';
    state.calMonth = { year: Number(m[1]), month: Number(m[2]) };
    state.anchorDate = key;
    state.focusDate = key;
    setScaleActive('day');
    if (state.view !== 'calendar') setView('calendar');
    renderBoard();
    renderCharts('calendar');
    toast('已定位：' + key, 'info');
  }
  function gotoMonth(y, m) {
    state.scale = 'month';
    state.calMonth = { year: Number(y), month: Number(m) };
    state.anchorDate = '';
    state.focusDate = '';
    setScaleActive('month');
    renderBoard();
    renderCharts('calendar');
  }
  /* 「记一笔」默认日期：跟着当前粒度走，天→当天、周→本周内、月/年→本月内 */
  function defaultAddDate() {
    var t = new Date();
    if (state.scale === 'day') return dateKey(anchorDate());
    if (state.scale === 'week') {
      var b = rangeBounds();
      return (t >= b.from && t <= b.to) ? dateKey(t) : dateKey(b.from);
    }
    var same = t.getFullYear() === state.calMonth.year && t.getMonth() + 1 === state.calMonth.month;
    return same ? dateKey(t) : dateKey(new Date(state.calMonth.year, state.calMonth.month - 1, 1));
  }
  /* v1.0.76：进入日历默认就是「今天」的天页面。
     统一收口到这个函数：导航点日历、首次加载都走它；顶部「回到今天」按钮也复用。
     深链（jumpToDay / jumpToDetail）会自己指定日期，不走这里，避免被覆盖。 */
  function gotoToday() {
    var d = new Date();
    setAnchor(d);
    state.scale = 'day';
    state.focusDate = '';
    setScaleActive('day');
  }
  /* ---------------- 时间粒度菜单（v1.13.1，只在手机端出现） ----------------
     v1.13.1：390px 下「年 月 周 天」那排独占一行，工具条被迫折成三行，
     日历被压下去 148px。手机上把它收成日期框右侧一颗「天 ▾」，点开再选；
     桌面（≥620px）仍是原来那排分段按钮，这颗按钮 display:none。
     选中态只有一处真相：setSegActive 写分段控件，syncScaleUI 把同一份值
     抄到按钮文案和菜单勾选上，两条路径（点分段 / 点菜单）都走 setScaleActive。 */
  var SCALE_LABEL = { year: '年', month: '月', week: '周', day: '天' };
  function syncScaleUI(v) {
    v = String(v || 'day');
    var lab = SCALE_LABEL[v] || '天';
    var t = $('scaleBtnText');
    if (t) t.textContent = lab;
    var btn = $('scaleBtn');
    if (btn) btn.setAttribute('aria-label', '时间粒度：' + lab + '，点击切换');
    var menu = $('scaleMenu');
    if (!menu) return;
    var items = [].slice.call(menu.querySelectorAll('button[data-scale]'));
    items.forEach(function (b) {
      var on = b.getAttribute('data-scale') === v;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  function setScaleActive(v) {
    setSegActive($('scaleSeg'), 'data-scale', v);
    syncScaleUI(v);
  }
  function closeScaleMenu() {
    var menu = $('scaleMenu'), btn = $('scaleBtn');
    if (menu) menu.hidden = true;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.classList.remove('is-open');
    }
  }
  function bindScaleMenu() {
    var btn = $('scaleBtn'), menu = $('scaleMenu');
    syncScaleUI(state.scale);
    if (!btn || !menu) return;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!menu.hidden) { closeScaleMenu(); return; }
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      btn.classList.add('is-open');
      /* 贴着按钮下沿、右对齐；下面放不开就翻到上面（和备份菜单同一套算法） */
      var r = btn.getBoundingClientRect();
      var w = menu.offsetWidth, h = menu.offsetHeight;
      var left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
      var top = r.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
      menu.style.left = Math.round(left) + 'px';
      menu.style.top = Math.round(top) + 'px';
      menu.style.setProperty('--cm-ox', Math.round(r.right - left - 16) + 'px');
      menu.style.setProperty('--cm-oy', '10px');
      var on = menu.querySelector('button.is-active') || menu.querySelector('button');
      if (on) on.focus();
    });
    menu.addEventListener('click', function (e) {
      var it = e.target.closest ? e.target.closest('button[data-scale]') : null;
      if (!it) return;
      var v = it.getAttribute('data-scale');
      closeScaleMenu();
      /* setScale 内部会调 setScaleActive，按钮文案与勾选自动跟上 */
      if (v && v !== state.scale) setScale(v);
    });
    document.addEventListener('click', function (e) {
      if (menu.hidden) return;
      if (menu.contains(e.target)) return;
      if (e.target.closest && e.target.closest('#scaleBtn')) return;
      closeScaleMenu();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeScaleMenu(); });
    window.addEventListener('resize', function () { if (!menu.hidden) closeScaleMenu(); });
  }
  function setScale(s) {
    softReset();                        /* 翻到一半换粒度：先把动画收干净 */
    state.scale = s;
    if (s === 'day' || s === 'week') {
      if (!state.anchorDate) {
        var t = new Date();
        var sameMonth = t.getFullYear() === state.calMonth.year && t.getMonth() + 1 === state.calMonth.month;
        setAnchor(sameMonth ? t : new Date(state.calMonth.year, state.calMonth.month - 1, 1));
      }
    } else {
      var d = anchorDate();
      state.calMonth = { year: d.getFullYear(), month: d.getMonth() + 1 };
    }
    state.focusDate = '';
    setScaleActive(s);
    renderBoard();
    renderCharts('calendar');
  }
  function jumpMonthFromRow(row) {
    if (row) jumpToDetail({ reset: true, year: row.year, month: row.month });
  }

  /* ---------------- 图表：总览 ---------------- */
  /* ---------------- 月度收支小结（v1.0.90 / v1.0.97） ----------------
     趋势图只占一部分宽度，横轴月份多了就只剩几个刻度，柱子高低能看出形状，
     具体数字和「这个月比上个月怎么样」全读不出来。所以在这张图上面补一行
     硬数字：支出 / 收入 / 结余。
     当月是不完整的，所以环比拿**上月同一个日号**之前的部分来比 —— 否则每月
     初打开都是「暴跌 90%」，这种对比还不如没有。
     v1.0.97：范围切到「某一年」时，这一行改成那年的合计，对比换成「较上年
     同期」（今年只比到本月，往年比整年）。 */
  function renderTrendSum(p, rows, avgExp) {
    var box = $('trendSum');
    if (!box) return;
    if (!rows || !rows.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;

    var now = new Date();
    var isYear = String(state.trendRange) !== '12m';
    var last = rows[rows.length - 1];
    var isCur = last.year === now.getFullYear() && last.month === now.getMonth() + 1;
    var cut = isCur ? now.getDate() : 31;
    var prev = rows.length > 1 ? rows[rows.length - 2] : null;

    function moneyText(v) {
      var n = Math.round(Number(v) || 0);
      return (n < 0 ? '−¥' : '¥') + Math.abs(n).toLocaleString('zh-CN');
    }

    function delta(cur, base) {
      /* 没有可比的基数（没有上个月，或上月同期是 0）就给一条短横，
         不显示空白 —— 三格一样高，少一个会更像漏了 */
      if (base == null || !Math.abs(base)) return '<em class="is-flat">—</em>';
      /* 结余可能上月为负，环比除以 |上月| 才不会算出「改善 160%」这种怪数 */
      var b = Math.abs(base);
      var d = (cur - base) / b * 100;
      if (!isFinite(d)) return '<em class="is-flat">—</em>';
      if (Math.abs(d) < .05) return '<em class="is-flat">持平</em>';
      /* 基数很小时百分比会飙到四位数（上月同期只花了 10 块，这个月 2000），
         这种数写全了会把这一格撑爆、把百分号挤出可视区，直接截到 999%+ */
      if (Math.abs(d) >= 1000) {
        return '<em class="' + (d > 0 ? 'is-up' : 'is-down') + '">' + (d > 0 ? '↑' : '↓') + '999%+</em>';
      }
      return '<em class="' + (d > 0 ? 'is-up' : 'is-down') + '">' +
        (d > 0 ? '↑' : '↓') + Math.abs(d).toFixed(1) + '%</em>';
    }

    var curE, curI, curB, pE = null, pI = null, capText, cmpText, tipPrefix;

    if (isYear) {
      /* 年份范围：合计这一年的 12 个月 */
      var y = rows[0].year;
      curE = 0; curI = 0;
      rows.forEach(function (r) { curE += r.expense; curI += r.income; });
      curE = round(curE); curI = round(curI); curB = round(curI - curE);
      var upto = (y === now.getFullYear()) ? now.getMonth() + 1 : 12;
      var pe = 0, pi = 0, any = false;
      scopeRecords().forEach(function (r) {
        if (r.year !== y - 1 || r.month > upto) return;
        any = true;
        if (r.type === 'income') pi += r.amount; else pe += r.amount;
      });
      if (any) { pE = round(pe); pI = round(pi); }
      capText = y + ' 年合计' + (upto < 12 ? ' · 截至 ' + upto + ' 月' : '');
      cmpText = (pE === null ? '' : '较 ' + (y - 1) + ' 年同期');
      tipPrefix = y + ' 年';
    } else {
      curE = last.expense; curI = last.income; curB = last.balance;
      if (state.trendCmp === 'yoy') {
        /* v1.8.5：同比 —— 拿去年同一个自然月、同一个日号之前的部分来比。
           近 12 个月这份数据里通常没有去年同月（正好 12 格滚动），
           所以直接翻原始记录，而不是从 rows 里找。 */
        var ly = last.year - 1, le = 0, li = 0, anyY = false;
        scopeRecords().forEach(function (r) {
          if (r.year !== ly || r.month !== last.month) return;
          var dy = Number(String(r.date || '').slice(8, 10)) || 31;
          if (dy > cut) return;
          anyY = true;
          if (r.type === 'income') li += r.amount; else le += r.amount;
        });
        if (anyY) { pE = round(le); pI = round(li); }
        cmpText = anyY ? '较去年同月' : '去年同月无数据';
      } else if (prev) {
        var pe2 = 0, pi2 = 0, any2 = false;
        scopeRecords().forEach(function (r) {
          if (r.year !== prev.year || r.month !== prev.month) return;
          var d = Number(String(r.date || '').slice(8, 10)) || 31;
          if (d > cut) return;
          any2 = true;
          if (r.type === 'income') pi2 += r.amount; else pe2 += r.amount;
        });
        if (any2) { pE = round(pe2); pI = round(pi2); }
        cmpText = '较上月同期';
      }
      capText = last.month + ' 月' + (isCur ? ' · 截至 ' + now.getDate() + ' 日' : '');
      tipPrefix = '本月';
    }

    var pB = (pE === null || pI === null) ? null : round(pI - pE);
    /* 图上那条虚线没有字，把「月均」写在这里 —— 看图时眼睛先扫这一行 */
    var avgNote = (state.trendScope !== 'income' && avgExp > 0)
      ? ' · 月均 ' + moneyText(avgExp) : '';

    /* v1.8.5：这一行右边那半句"较上月同期"，本身就是环比/同比的开关。
       做成按钮而不是再加一个 seg：卡片头部已经排了年份和范围两排控件，
       再塞一枚分段控件会把标题挤到第三行去；而"跟谁比"恰好就是这句话在说的事。 */
    var cmpHTML = (isYear || !cmpText)
      ? '<em>' + cmpText + '</em>'
      : '<button type="button" class="ts-cmp" data-cmp="' + (state.trendCmp === 'yoy' ? 'mom' : 'yoy') + '"' +
        ' title="点击切换环比 / 同比" aria-label="当前' + (state.trendCmp === 'yoy' ? '同比' : '环比') +
        '，点击切换为' + (state.trendCmp === 'yoy' ? '环比' : '同比') + '">' + cmpText +
        '<i aria-hidden="true">⇄</i></button>';

    /* v1.18.0 隐私：范围是「支出」时，小结只留支出这一格；
       收入和结余两格直接不渲染，不显示成 0。 */
    var expOnly = state.trendScope === 'expense';
    box.innerHTML =
      '<div class="ts-cap"><span>' + capText + avgNote + '</span>' +
        cmpHTML + '</div>' +
      '<div class="ts-row' + (expOnly ? ' is-exp-only' : '') + '">' +
        '<div class="ts-cell" title="' + tipPrefix + '支出' + (pE === null ? '' : '，对比期 ' + moneyText(pE)) + '">' +
          '<i class="ts-e">支出</i><b data-ts="e">¥0</b>' + delta(curE, pE) + '</div>' +
        (expOnly ? '' :
        '<div class="ts-cell" title="' + tipPrefix + '收入' + (pI === null ? '' : '，对比期 ' + moneyText(pI)) + '">' +
          '<i class="ts-i">收入</i><b data-ts="i">¥0</b>' + delta(curI, pI) + '</div>' +
        '<div class="ts-cell" title="' + tipPrefix + '结余' + (pB === null ? '' : '，对比期 ' + moneyText(pB)) + '">' +
          '<i class="ts-b">结余</i><b data-ts="b">¥0</b>' + delta(curB, pB) + '</div>') +
      '</div>';

    var ax = axis();
    rollNumber(ax, box.querySelector('[data-ts="e"]'), curE, moneyText, 0, 2000);
    if (!expOnly) {
      rollNumber(ax, box.querySelector('[data-ts="i"]'), curI, moneyText, 70, 2000);
      rollNumber(ax, box.querySelector('[data-ts="b"]'), curB, moneyText, 140, 2000);
    }

    /* 这块插进来会把下面的图表容器压矮。echarts 的画布高度是 init 那一刻
       量出来的，容器后变矮它不会自己跟——不补这一下，横轴那排月份刻度会被
       裁掉。用 ResizeObserver 而不是单次 rAF：卡片高度受栅格行高与标题换行
       影响，量一次未必是最终值。 */
    var el = $('chartTrend');
    if (el && typeof ResizeObserver !== 'undefined' && !el.__ro) {
      el.__ro = new ResizeObserver(function () {
        if (charts && charts.chartTrend) charts.chartTrend.resize();
      });
      el.__ro.observe(el);
    }
  }

  /* v1.0.97：趋势图的数据源。
     以前直接 monthlyAgg(scopeRecords()) —— 有多少个月就画多少根，2024-07 到
     2026-11 是 23 根，横轴刻度被 interval 抽成三四档，柱子上也放不下数字。
     现在只铺 12 格：
       '12m'  → 以「今天」和「最后一笔记录」里更晚的那个月为锚，往前数 12 格
       某年份  → 那年 1~12 月，没有记录的月份就是 0（空月在图上必须留位置，
                 否则「3 月没花钱」和「没有 3 月」看起来一样）
     返回的行结构和 monthlyAgg 一致，后面点柱子跳月、小结都还能用。 */
  function trendRows(recs) {
    var map = {};
    recs.forEach(function (r) {
      var k = r.year * 12 + (r.month - 1);
      if (!map[k]) map[k] = { income: 0, expense: 0, byCat: {} };
      var e = map[k];
      if (r.type === 'income') e.income += r.amount; else e.expense += r.amount;
      e.byCat[r.category] = (e.byCat[r.category] || 0) + r.amount;
    });
    var slots = [];
    if (String(state.trendRange) === '12m') {
      var now = new Date();
      var maxK = now.getFullYear() * 12 + now.getMonth();
      recs.forEach(function (r) {
        var k = r.year * 12 + (r.month - 1);
        if (k > maxK) maxK = k;
      });
      for (var i = 11; i >= 0; i--) slots.push(maxK - i);
    } else {
      var y = Number(state.trendRange) || new Date().getFullYear();
      var today = new Date();
      /* 当年只铺到本月：12 月还没到，画出来是一根贴着底的 0 —— 收入那条线
         会被它拽出一个「断崖跌到零」的假信号。往后的年份同理，一格都不画。 */
      var lastM = (y === today.getFullYear()) ? today.getMonth() : 11;
      if (y > today.getFullYear()) lastM = -1;
      for (var m = 0; m <= lastM; m++) slots.push(y * 12 + m);
    }
    return slots.map(function (k) {
      var y = Math.floor(k / 12), mo = (k % 12) + 1;
      var e = map[k] || { income: 0, expense: 0, byCat: {} };
      return {
        key: k, year: y, month: mo, label: String(y).slice(2) + '/' + pad2(mo),
        income: round(e.income), expense: round(e.expense),
        balance: round(e.income - e.expense), byCat: e.byCat
      };
    });
  }

  /* 柱底数字：12 根柱的空间里只放得下「几位数 + 可能一个万」，完整金额交给悬浮提示。
     千位不加千分位逗号（「1,552」比「1552」宽一截）；v1.9.1 起四位改用与纵轴
     同套的 2.8k / 1.2万 —— 380px 宽里「2754 2322 2438」会连成一串，看着像一个大数。 */
  function shortYuan(v) {
    var n = Math.round(Number(v) || 0);
    if (!n) return '';
    if (Math.abs(n) >= 1000) return fmtAxis(n);
    return String(n);
  }

  /* ---------------- 统计页「年度总结」（v1.24.0） ----------------
     模仿各大平台的年度报告：常驻在总览顶部（收支总览下面），不走弹窗。
     大数字 + 同比 + 关键词标签、年度进度、12 个月支出柱、年度之最、分类排行、
     一句话总结；点月份跳到账单当月，点最贵条目跳到当天。年份条现算（含今年），
     默认今年；「支出」隐私模式下自动去掉收入 / 结余 / 储蓄率。 */
  function renderAnnual() {
    var box = $('annualBody');
    if (!box) return;
    var now = new Date(), curY = now.getFullYear();
    var years = dataYears().slice().reverse();
    if (!state.annualYear || years.indexOf(Number(state.annualYear)) < 0) state.annualYear = years[0] || curY;
    var ybox = $('annualYear');
    if (ybox) {
      var sig = years.join(',');
      if (ybox.dataset.sig !== sig || !ybox.querySelector('button[data-ay]')) {
        ybox.dataset.sig = sig;
        ybox.innerHTML = '<span class="seg-ind" aria-hidden="true"></span>' +
          years.map(function (yy) { return '<button type="button" data-ay="' + yy + '">' + yy + '</button>'; }).join('');
      }
      setSegActive(ybox, 'data-ay', state.annualYear);
    }
    var y = Number(state.annualYear) || curY;
    var isCur = y === curY;
    var expOnly = state.trendScope === 'expense';
    var leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    var dimY = leap ? 366 : 365;
    var elapsed = isCur
      ? Math.min(dimY, Math.floor((Date.UTC(curY, now.getMonth(), now.getDate()) - Date.UTC(y, 0, 1)) / 864e5) + 1)
      : dimY;
    var recs = allRecords().filter(function (r) { return r.year === y && inStatsScope(r); });
    var prev = allRecords().filter(function (r) { return r.year === y - 1 && inStatsScope(r); });
    var sub = $('annualSub');
    if (sub) sub.textContent = isCur
      ? ('已过 ' + elapsed + ' / ' + dimY + ' 天 · 每天自动更新')
      : (y + ' 年 · 全年回顾');
    var progHTML = '<div class="an-prog" data-tip="' + esc(y + ' 年已过 ' + elapsed + ' / ' + dimY + ' 天') + '">' +
      '<span class="an-prog-track"><i style="width:' + (elapsed / dimY * 100).toFixed(2) + '%"></i></span>' +
      '<em>' + elapsed + ' / ' + dimY + ' 天</em></div>';
    if (!recs.length) {
      box.innerHTML = '<div class="an-empty">' +
        '<div class="an-empty-k">' + y + ' 年度总结</div>' +
        '<b>' + (isCur ? '新的一年才刚开始' : '这一年还没有记账') + '</b>' +
        '<p>' + (isCur ? '记下第一笔之后，这里会自动长出你的年度报告。' : '切到别的年份看看，或者回到今年。') + '</p>' +
        progHTML + '</div>';
      return;
    }
    var exp = [], inc = [];
    recs.forEach(function (r) { if (r.type === 'income') inc.push(r); else exp.push(r); });
    function sumAmt(list) { var t = 0; list.forEach(function (r) { t += r.amount; }); return round(t); }
    var totalExp = sumAmt(exp), totalInc = sumAmt(inc);
    var balance = round(totalInc - totalExp);
    var rate = totalInc > 0 ? balance / totalInc * 100 : null;
    /* 今年只过了一部分：拿去年「同一天号之前」的支出比，否则 1 月 2 日会显示「比去年少花 99%」 */
    var sameCut = isCur ? ((y - 1) + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate())) : '';
    var prevCmp = isCur ? prev.filter(function (r) { return String(r.date) <= sameCut; }) : prev;
    var prevExp = sumAmt(prevCmp.filter(function (r) { return r.type !== 'income'; }));
    var yoy = prevExp > 0 ? (totalExp - prevExp) / prevExp * 100 : null;
    var daySet = {}, expDaySet = {};
    recs.forEach(function (r) {
      daySet[r.date] = 1;
      if (r.type !== 'income') expDaySet[r.date] = 1;
    });
    var daysWith = Object.keys(daySet).length;
    var months = [];
    for (var mi = 0; mi < 12; mi++) months.push({ m: mi + 1, exp: 0, inc: 0, n: 0 });
    var byCat = {}, byDay = {}, byItem = {}, byWd = [0, 0, 0, 0, 0, 0, 0];
    var topRec = null;
    recs.forEach(function (r) {
      var mm = months[r.month - 1];
      if (!mm) return;
      mm.n++;
      if (r.type === 'income') { mm.inc += r.amount; return; }
      mm.exp += r.amount;
      byCat[r.category] = (byCat[r.category] || 0) + r.amount;
      var k = r.note || r.category;
      if (!byItem[k]) byItem[k] = { name: k, n: 0, sum: 0 };
      byItem[k].n++; byItem[k].sum += r.amount;
      if (!topRec || r.amount > topRec.amount) topRec = r;
      var wd = new Date(String(r.date) + 'T00:00:00').getDay();
      if (wd >= 0 && wd <= 6) byWd[wd] += r.amount;
      byDay[r.date] = (byDay[r.date] || 0) + r.amount;
    });
    var cats = Object.keys(byCat).map(function (c) { return { name: c, value: round(byCat[c]) }; })
      .sort(function (a, b) { return b.value - a.value; });
    var items = Object.keys(byItem).map(function (k) { return byItem[k]; })
      .sort(function (a, b) { return b.n - a.n || b.sum - a.sum; });
    var days = Object.keys(byDay).map(function (k) { return { date: k, value: round(byDay[k]) }; })
      .sort(function (a, b) { return b.value - a.value; });
    var peakDay = days[0] || null;
    var elapsedM = isCur ? now.getMonth() + 1 : 12;
    var maxM = 0, minM = null, expMonths = 0;
    months.forEach(function (mm) {
      mm.exp = round(mm.exp); mm.inc = round(mm.inc);
      if (mm.m > elapsedM) return;
      if (mm.exp > 0) expMonths++;
      if (mm.exp > maxM) maxM = mm.exp;
      if (mm.exp > 0 && (!minM || mm.exp < minM.exp)) minM = mm;
    });
    if (expMonths < 2) minM = null;
    /* v1.25.0：收支极值与每月固定支出。
       固定支出 = 同一项目（备注，缺备注退分类）在 ≥2 个不同月份出现、
       金额相近（2 个月 ≤ +8%，≥3 个月 ≤ +25%），按各月均值计「每月约 ¥X」。 */
    var incByDay = {}, topInc = null;
    inc.forEach(function (r) {
      incByDay[r.date] = round((incByDay[r.date] || 0) + r.amount);
      if (!topInc || r.amount > topInc.amount) topInc = r;
    });
    var incDays = Object.keys(incByDay).map(function (k) { return { date: k, value: incByDay[k] }; })
      .sort(function (a, b) { return b.value - a.value; });
    var incPeakDay = incDays[0] || null;
    var maxMonth = null, incMaxMonth = null, incMaxM = 0;
    months.forEach(function (mm) {
      if (mm.m > elapsedM) return;
      if (!maxMonth || mm.exp > maxMonth.exp) maxMonth = mm;
      if (mm.inc > incMaxM) { incMaxM = mm.inc; incMaxMonth = mm; }
    });
    var fixGroups = {};
    exp.forEach(function (r) {
      var k = String(r.note || '').trim().replace(/\s+/g, ' ');
      if (!k) k = String(r.category || '') + (r.subcategory ? '·' + r.subcategory : '');
      if (!k) return;
      if (!fixGroups[k]) fixGroups[k] = { name: k, list: [] };
      fixGroups[k].list.push(r);
    });
    var fixedAll = [];
    Object.keys(fixGroups).forEach(function (k) {
      var g = fixGroups[k], ms = {}, amts = [], lastDate = '';
      g.list.forEach(function (r) { ms[r.month] = 1; amts.push(r.amount); if (r.date > lastDate) lastDate = r.date; });
      var nm = Object.keys(ms).length;
      if (nm < 2) return;
      var mn = Math.min.apply(null, amts), mx = Math.max.apply(null, amts);
      if (mn <= 0 || mx > mn * (nm >= 3 ? 1.25 : 1.08)) return;
      var avg = round(amts.reduce(function (a, b) { return a + b; }, 0) / amts.length);
      fixedAll.push({ name: k, monthly: avg, months: nm, lastDate: lastDate });
    });
    fixedAll.sort(function (a, b) { return b.monthly - a.monthly || b.months - a.months; });
    var fixedMonthly = round(fixedAll.reduce(function (t, f) { return t + f.monthly; }, 0));
    var avgMonth = totalExp / Math.max(1, elapsedM), avgDay = totalExp / Math.max(1, elapsed);
    var wkPctTile = totalExp > 0 ? (byWd[0] + byWd[6]) / totalExp * 100 : 0;
    /* 最长连续记账（按自然日连续，中间断一天重新计） */
    var dates = Object.keys(daySet).sort();
    var streak = 0, bestStreak = 0, prevT = null;
    dates.forEach(function (d) {
      var t = new Date(d + 'T00:00:00').getTime();
      if (prevT !== null && Math.round((t - prevT) / 864e5) === 1) streak++; else streak = 1;
      if (streak > bestStreak) bestStreak = streak;
      prevT = t;
    });
    /* 年度关键词标签：按数据挑 2~4 枚 */
    var tags = [];
    if (!expOnly && totalInc > 0 && rate !== null) {
      if (rate >= 40) tags.push(['存钱高手', 'good']);
      else if (rate >= 15) tags.push(['小有结余', 'good']);
      else if (rate >= 0) tags.push(['月光预警', 'warn']);
      else tags.push(['入不敷出', 'bad']);
    }
    if (cats.length) tags.push([cats[0].name + '常客', 'cat']);
    if (daysWith / dimY >= 0.6) tags.push(['日日有账', 'good']);
    if (bestStreak >= 7) tags.push(['连记 ' + bestStreak + ' 天', 'cat']);
    if (topRec && totalExp > 0 && topRec.amount >= (totalExp / Math.max(1, exp.length)) * 4) tags.push(['大额手笔', 'warn']);
    var wkSum = byWd[0] + byWd[6];
    if (totalExp > 0) {
      var wkPct = wkSum / totalExp;
      if (wkPct >= 0.4) tags.push(['周末玩家', 'cat']);
      else if (wkPct <= 0.18 && exp.length >= 20) tags.push(['工作日选手', 'cat']);
    }
    tags = tags.slice(0, 4);
    function shortV(v) {
      if (v >= 10000) return '¥' + (v / 10000).toFixed(v >= 100000 ? 0 : 1) + '万';
      if (v >= 1000) return '¥' + (v / 1000).toFixed(1) + 'k';
      return '¥' + Math.round(v);
    }
    function dateCn(d) {
      var p = String(d || '').split('-');
      return p.length === 3 ? (Number(p[1]) + ' 月 ' + Number(p[2]) + ' 日') : d;
    }
    function kv(k, v) { return '<div class="an-kv"><i>' + k + '</i><b>' + v + '</b></div>'; }
    var yoyHTML = '';
    if (yoy !== null) {
      var ycls = yoy > 0.05 ? 'is-up' : yoy < -0.05 ? 'is-down' : 'is-flat';
      var yarr = yoy > 0.05 ? '▲' : yoy < -0.05 ? '▼' : '＝';
      yoyHTML = '<em class="an-yoy ' + ycls + '">较 ' + (y - 1) + ' 年' + (isCur ? '同期' : '') + ' ' + yarr + ' ' + Math.abs(yoy).toFixed(1) + '%</em>';
    } else if (prevCmp.length) {
      yoyHTML = '<em class="an-yoy is-flat">' + (y - 1) + ' 年' + (isCur ? '同期' : '') + '无支出记录</em>';
    }
    var lede = (isCur ? y + ' 年已过去 ' + elapsed + ' 天，' : '') +
      '你在 ' + daysWith + ' 天里记下 ' + recs.length + ' 笔' +
      (totalExp > 0 ? '，花掉 ' + fmtBig(totalExp) + '，日均 ' + fmtBig(totalExp / Math.max(1, elapsed)) : '') +
      (bestStreak > 2 ? '；最长连续记账 ' + bestStreak + ' 天' : '') + '。';
    var hero = '<section class="an-hero">' +
      '<div class="an-hero-main">' +
        '<div class="an-eyebrow"><span>' + y + '</span> · ' + (isCur ? '年度进行中' : '年度账本报告') + '</div>' +
        '<div class="an-big"><span>' + (isCur ? '今年以来支出' : '全年支出') + '</span><b>' + fmtBig(totalExp) + '</b>' + yoyHTML + '</div>' +
        '<p class="an-lede">' + esc(lede) + '</p>' +
        (tags.length ? '<div class="an-tags">' + tags.map(function (t) {
          return '<span class="an-tag is-' + t[1] + '">' + esc(t[0]) + '</span>';
        }).join('') + '</div>' : '') +
      '</div>' +
      '<div class="an-hero-side">' +
        (expOnly
          ? kv('记账天数', daysWith + ' 天') + kv('记账笔数', recs.length + ' 笔') + kv('支出笔均', fmtBig(exp.length ? totalExp / exp.length : 0))
          : kv('总收入', fmtBig(totalInc)) + kv('净结余', fmtBig(balance)) + kv('储蓄率', rate === null ? '—' : rate.toFixed(1) + '%')) +
      '</div></section>';
    var barsHTML = months.map(function (mm) {
      var future = isCur && mm.m > elapsedM;
      var h = maxM > 0 ? Math.round(mm.exp / maxM * 100) : 0;
      var peak = !future && mm.exp > 0 && mm.exp === maxM;
      var tip = y + ' 年 ' + mm.m + ' 月：支出 ' + fmtBig(mm.exp) +
        (expOnly ? '' : ' · 收入 ' + fmtBig(mm.inc)) + (mm.n ? ' · ' + mm.n + ' 笔' : ' · 无记录');
      return '<button type="button" class="an-mcol' + (peak ? ' is-peak' : '') + (future ? ' is-future' : '') + '"' +
        ' data-an-month="' + mm.m + '" data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '"' + (future ? ' disabled' : '') + '>' +
        '<em class="an-mval">' + (peak ? shortV(mm.exp) : '') + '</em>' +
        '<span class="an-mtrack"><i style="height:' + h + '%"></i></span>' +
        '<span class="an-mlab">' + mm.m + '</span></button>';
    }).join('');
    var monthsPanel = '<div class="an-panel an-months">' +
      '<div class="an-pttl">月度支出<span>点月份看当月明细</span></div>' +
      '<div class="an-bars">' + barsHTML + '</div></div>';
    function factRow(k, main, val, attrs) {
      var tag = attrs ? 'button type="button"' : 'div';
      return '<' + tag + ' class="an-fact' + (attrs ? ' is-link' : '') + '"' + (attrs || '') + '>' +
        '<span class="an-fact-k">' + k + '</span>' +
        '<span class="an-fact-m">' + esc(main) + '</span>' +
        '<span class="an-fact-v">' + esc(val) + '</span></' + (attrs ? 'button' : 'div') + '>';
    }
    var factsPanel = '<div class="an-panel an-facts">' +
      '<div class="an-pttl">年度之最</div>' +
      '<div class="an-factlist">' +
        factRow('最贵的一天', peakDay ? dateCn(peakDay.date) : '—', peakDay ? fmtBig(peakDay.value) : '', peakDay ? ' data-an-day="' + esc(peakDay.date) + '"' : '') +
        factRow('最贵的一笔', topRec ? (topRec.note || topRec.category) : '—', topRec ? fmtBig(topRec.amount) : '', topRec ? ' data-an-day="' + esc(topRec.date) + '"' : '') +
        factRow('最省钱的月份', minM ? minM.m + ' 月' : '—', minM ? fmtBig(minM.exp) : '') +
        factRow('最常消费', items[0] ? items[0].name : '—', items[0] ? items[0].n + ' 次' : '') +
        factRow('最长连续记账', bestStreak ? bestStreak + ' 天' : '—', daysWith ? '共 ' + daysWith + ' 天有账' : '') +
      '</div></div>';
    var pal = palette();
    var catMax = cats.length ? cats[0].value : 1;
    var catsHTML = cats.slice(0, 5).map(function (c) {
      var col = catColor(pal, c.name);
      var pct = totalExp > 0 ? c.value / totalExp * 100 : 0;
      return '<div class="an-cat">' +
        '<span class="an-cat-n"><i style="background:' + col + '"></i>' + esc(c.name) + '</span>' +
        '<span class="an-cat-v">' + fmtBig(c.value) + '</span>' +
        '<span class="an-cat-p">' + pct.toFixed(0) + '%</span>' +
        '<span class="an-cat-t"><b style="width:' + (c.value / catMax * 100).toFixed(1) + '%;background:' + col + '"></b></span></div>';
    }).join('');
    var catsPanel = '<div class="an-panel an-catpanel">' +
      '<div class="an-pttl">分类排行<span>占全年支出</span></div>' +
      '<div class="an-cats">' + (catsHTML || '<p class="an-none">还没有支出记录</p>') + '</div></div>';
    var tileData = [];
    if (!expOnly) {
      tileData.push(['年度收入', fmtBig(totalInc), inc.length + ' 笔']);
      tileData.push(['年度结余', fmtBig(balance), rate === null ? '—' : '储蓄率 ' + rate.toFixed(1) + '%']);
    }
    tileData.push(['月均支出', fmtBig(avgMonth), (isCur ? '已过 ' : '全年 ') + elapsedM + ' 个月']);
    tileData.push(['日均支出', fmtBig(avgDay), '已过 ' + elapsed + ' 天']);
    tileData.push(['记账天数', daysWith + ' 天', '占' + (isCur ? '已过 ' + elapsed : dimY) + ' 天的 ' + (daysWith / (isCur ? elapsed : dimY) * 100).toFixed(0) + '%']);
    tileData.push(['周末支出', fmtBig(wkSum), totalExp > 0 ? '占支出 ' + wkPctTile.toFixed(0) + '%' : '—']);
    tileData.push(['支出笔均', fmtBig(exp.length ? totalExp / exp.length : 0), exp.length + ' 笔支出']);
    tileData.push(['支出最多月', maxMonth && maxMonth.exp > 0 ? maxMonth.m + ' 月' : '—', maxMonth && maxMonth.exp > 0 ? fmtBig(maxMonth.exp) : '']);
    if (!expOnly) tileData = tileData.slice(0, 6);   /* 隐私模式已自动少收入/结余两格，保持 6 格 */
    var metricsHTML = '<div class="an-metrics">' + tileData.map(function (t) {
      return '<div class="an-tile"><i>' + esc(t[0]) + '</i><b>' + esc(t[1]) + '</b><em>' + esc(t[2]) + '</em></div>';
    }).join('') + '</div>';
    var extRows = [
      factRow('花费最多一天', peakDay ? dateCn(peakDay.date) : '—', peakDay ? fmtBig(peakDay.value) : '', peakDay ? ' data-an-day="' + esc(peakDay.date) + '"' : ''),
      factRow('花费最贵一笔', topRec ? (topRec.note || topRec.category) : '—', topRec ? fmtBig(topRec.amount) : '', topRec ? ' data-an-day="' + esc(topRec.date) + '"' : '')
    ];
    if (!expOnly) {
      extRows.push(factRow('收入最多一天', incPeakDay ? dateCn(incPeakDay.date) : '—', incPeakDay ? fmtBig(incPeakDay.value) : '', incPeakDay ? ' data-an-day="' + esc(incPeakDay.date) + '"' : ''));
      extRows.push(factRow('收入最贵一笔', topInc ? (topInc.note || topInc.category) : '—', topInc ? fmtBig(topInc.amount) : '', topInc ? ' data-an-day="' + esc(topInc.date) + '"' : ''));
      extRows.push(factRow('收入最多月', incMaxMonth ? incMaxMonth.m + ' 月' : '—', incMaxMonth ? fmtBig(incMaxMonth.inc) : '', incMaxMonth ? ' data-an-month="' + incMaxMonth.m + '"' : ''));
    }
    extRows.push(factRow('支出最多月', maxMonth && maxMonth.exp > 0 ? maxMonth.m + ' 月' : '—', maxMonth && maxMonth.exp > 0 ? fmtBig(maxMonth.exp) : '', maxMonth && maxMonth.exp > 0 ? ' data-an-month="' + maxMonth.m + '"' : ''));
    var extremesPanel = '<div class="an-panel an-extremes">' +
      '<div class="an-pttl">收支极值<span>点条目跳到当天 / 当月</span></div>' +
      '<div class="an-factlist">' + extRows.join('') + '</div></div>';
    var fixedRows = fixedAll.length ? fixedAll.slice(0, 5).map(function (f) {
      return '<button type="button" class="an-fix-row" data-an-day="' + esc(f.lastDate) +
        '" data-tip="' + esc(f.name + ' · ' + f.months + ' 个月有记录，点此看最近一次') + '">' +
        '<span>' + esc(f.name) + '</span><b>' + fmtBig(f.monthly) + '</b><i>' + f.months + ' 个月</i></button>';
    }).join('') : '<p class="an-none">还没有识别出固定支出：同一项目在不同月份出现 ≥2 次、金额相近才算</p>';
    var fixedPanel = '<div class="an-panel an-fixed">' +
      '<div class="an-pttl">每月固定支出<span>跨月重复 · 金额相近</span></div>' +
      '<div class="an-fix-sum">合计约 <b>' + fmtBig(fixedMonthly) + '</b> / 月' +
      (fixedAll.length ? '<em>' + fixedAll.length + ' 项</em>' : '') + '</div>' +
      '<div class="an-fix-list">' + fixedRows + '</div></div>';
    var extraHTML = '<div class="an-extra">' + extremesPanel + fixedPanel + '</div>';
    var noteParts = [];
    noteParts.push(y + ' 年你在 ' + daysWith + ' 天里记了 ' + recs.length + ' 笔账');
    if (totalExp > 0) {
      noteParts.push((expOnly ? '' : '收入 ' + fmtBig(totalInc) + '、') + '支出 ' + fmtBig(totalExp) +
        (isCur ? '' : '，日均 ' + fmtBig(totalExp / dimY)));
    }
    if (peakDay) noteParts.push('花费最多的一天是 ' + dateCn(peakDay.date) + '（' + fmtBig(peakDay.value) + '）');
    if (!expOnly && incPeakDay) noteParts.push('收入最多的一天是 ' + dateCn(incPeakDay.date) + '（' + fmtBig(incPeakDay.value) + '）');
    if (cats.length && totalExp > 0) noteParts.push(cats[0].name + '占支出的 ' + (cats[0].value / totalExp * 100).toFixed(0) + '%');
    if (fixedAll.length) noteParts.push('每月固定支出约 ' + fmtBig(fixedMonthly) + '（' + fixedAll.length + ' 项）');
    if (!expOnly && yoy !== null) noteParts.push('比 ' + (y - 1) + ' 年' + (isCur ? '同期' : '') + (yoy >= 0 ? '多花 ' : '少花 ') + Math.abs(yoy).toFixed(1) + '%');
    var noteHTML = '<p class="an-note">' + esc(noteParts.join('，') + '。') + '</p>';
    box.innerHTML = hero + progHTML +
      '<div class="an-grid">' + monthsPanel + factsPanel + catsPanel + '</div>' +
      metricsHTML + extraHTML + noteHTML;
  }

  /* v1.11.6 #3：年度最贵的一天 / 最贵的一笔 —— 两个极值榜单，
     纯 DOM 卡，不占 ECharts 实例；数据跟着顶部年份筛选走。 */
  function renderPriciest() {
    var box = $('priciestBody');
    if (!box) return;
    var y = state.year === 'all' ? new Date().getFullYear() : Number(state.year) || new Date().getFullYear();
    var recs = allRecords().filter(function (r) { return r.year === y && r.type !== 'income'; });
    var byDay = {};
    var top = null;
    recs.forEach(function (r) {
      byDay[r.date] = round((byDay[r.date] || 0) + r.amount);
      if (!top || r.amount > top.amount) top = r;
    });
    var days = Object.keys(byDay).map(function (k) { return { date: k, amount: byDay[k] }; })
      .sort(function (a, b) { return b.amount - a.amount; }).slice(0, 3);
    var sub = $('priciestSub');
    if (sub) sub.textContent = y + ' 年 · 花了 ' + fmtBig(recs.reduce(function (n, r) { return n + r.amount; }, 0));
    function row(main, label, amount, day) {
      return '<button type="button" class="pr-row" data-day="' + esc(day || '') + '">' +
        '<span class="pr-dot"></span><span class="pr-main">' + esc(main) + '</span>' +
        '<b>' + fmtBig(amount) + '</b><i>' + esc(label) + '</i></button>';
    }
    box.innerHTML =
      '<div class="pr-group"><h4>最贵的一天</h4>' +
      (days.length ? days.map(function (d) {
        return row(d.date.slice(5).replace('-', ' 月 ') + ' 日', d.date, d.amount, d.date);
      }).join('') : '<p class="pr-empty">这一年还没有支出记录</p>') + '</div>' +
      '<div class="pr-group"><h4>最贵的一笔</h4>' +
      (top ? row(top.note || top.category || '未命名', top.date, top.amount, top.date)
        : '<p class="pr-empty">这一年还没有支出记录</p>') + '</div>';
  }

  function renderTrend(p) {
    fillTrendYears();
    var rows = trendRows(scopeRecords());
    trendPeekRows = rows;
    var labels = rows.map(function (r) { return r.label; });
    var isYear = String(state.trendRange) !== '12m';
    /* v1.8.5：同比时把去年同月的数据也算一份，挂在提示气泡里对照 */
    var yoyMap = null;
    if (!isYear && state.trendCmp === 'yoy') {
      yoyMap = {};
      scopeRecords().forEach(function (r) {
        var k = r.year * 12 + (r.month - 1);
        if (!yoyMap[k]) yoyMap[k] = { e: 0, i: 0 };
        if (r.type === 'income') yoyMap[k].i += r.amount; else yoyMap[k].e += r.amount;
      });
    }
    /* 只有 12 根柱，柱顶放得下数；收入走折线时数字会和柱子上的数错位，
       所以只在「只看收入」时才给折线挂标签。 */
    var showBarLabel = true;
    var expVals = rows.map(function (r) { return r.expense; });
    var expSum = 0, expN = 0;
    expVals.forEach(function (v) { if (v > 0) { expSum += v; expN++; } });
    var expAvg = expN ? expSum / expN : 0;

    /* v1.9.0：支出和收入共用一个纵轴时，收入（两万级）把刻度撑到 2.5 万，
       三千上下的支出柱全被压成一片等高的小方块，按月看不出差别。
       改成双轴：支出走左轴、收入走右轴，各自按自己的最大值定刻度。
       两条都显示时才分轴（只看支出 / 只看收入时单轴更干净）。 */
    var showExp = state.trendScope !== 'income';
    var showInc = state.trendScope !== 'expense';
    var dual = showExp && showInc;
    var expMax = 0, incMax = 0;
    expVals.forEach(function (v) { if (v > expMax) expMax = v; });
    rows.forEach(function (r) { if (r.income > incMax) incMax = r.income; });
    var series = [];
    if (showExp) {
      series.push({
        name: '支出', type: 'bar', barMaxWidth: 26, z: 3, yAxisIndex: 0,
        data: expVals,
        itemStyle: { borderRadius: [5, 5, 0, 0], color: gradV(withAlpha(p.expense, .88), withAlpha(p.expense, .14)) },
        emphasis: { itemStyle: { color: p.expense } },
        animationDelay: function (i) { return i * 20; },
        label: {
          /* 数字放柱底而不是柱顶：分轴后收入线正好从柱顶一带掠过，
             挂在外面会被线穿成一串；柱底是淡色渐变，深色数字读得清。 */
          show: showBarLabel, position: 'insideBottom', distance: 4,
          /* 用正文色而不是支出色：柱底是 14% 透明度的渐变，深色主题下
             深绿字压在上面几乎看不见，正文色两头都能读 */
          color: p.text, fontSize: 9, fontFamily: p.font, fontWeight: 700,
          formatter: function (o2) { return shortYuan(o2.value); }
        },
        /* 一条虚线标出「这段时间的月均支出」：柱子高低一眼能比，但「这个月算不算
           偏多」需要一条参照线才读得出来。线上的字不放在图里 —— 11 根柱顶都写着
           数，标在哪里都会压住一个；均值改成写在上面那行小结里（见 renderTrendSum）。 */
        markLine: expAvg > 0 ? {
          silent: true, symbol: 'none', animation: false,
          lineStyle: { type: [4, 4], color: withAlpha(p.expense, .55), width: 1.2 },
          label: { show: false },
          data: [{ yAxis: round(expAvg) }]
        } : undefined
      });
    }
    if (showInc) {
      series.push({
        name: '收入', type: 'line', smooth: .34, symbol: 'circle', symbolSize: dual ? 5 : 6,
        /* 分轴后支出柱顶的数字常和收入线的圆点撞在同一高度，读起来一串糊字：
           双轴时只留线、不铺圆点，hover 时再亮出来。 */
        /* z 压在柱子下面：线从柱背后穿过，只在柱间与柱顶之上露出来 */
        showSymbol: !dual, z: dual ? 1 : 3, yAxisIndex: dual ? 1 : 0,
        data: rows.map(function (r) { return r.income; }),
        lineStyle: { width: dual ? 1.8 : 2.4, color: withAlpha(p.income, dual ? .58 : 1) },
        itemStyle: { color: p.income, borderColor: p.surface, borderWidth: 2 },
        /* 不再铺面积：工资这种每月几乎一样的收入会是一条贴在顶上的水平线，
           面积一直填到轴底，整张图变成一块红底，柱子全被盖住。
           细线 + 上方的小结数字，比一片色块读得清楚。 */
        emphasis: { focus: 'series' },
        label: {
          show: state.trendScope === 'income', position: 'top', distance: 4,
          color: p.income, fontSize: 9.5, fontFamily: p.font, fontWeight: 600,
          formatter: function (o2) { return shortYuan(o2.value); }
        }
      });
    }
    var o = baseOption(p);
    o.color = [p.expense, p.income];
    /* 图上不放图例：上面那行小结里「支出 / 收入」两个词已经用同一个色标了，
       既省掉 40px 的顶部留白（这张卡只剩 185px 给图，横轴刻度会被挤没），
       也不用在同一张卡里出现两套「谁是谁」。 */
    o.legend = { show: false };
    /* 顶部留白从 16 加到 26：柱顶要写数字，贴着上边框会被裁 */
    o.grid = { left: 6, right: 12, top: 26, bottom: 6, containLabel: true };
    o.tooltip = tooltipCommon(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: withAlpha(p.muted, .09) } },
      /* 横轴为了不挤只写「11月」，这里补回年份；顺手把结余也算给出来 */
      formatter: function (ps) {
        if (!ps || !ps.length) return '';
        var row = rows[ps[0].dataIndex];
        if (!row) return '';
        var body = ps.map(function (it) {
          var v = (it.value && it.value.value !== undefined) ? it.value.value : it.value;
          return '<div style="display:flex;align-items:center;gap:7px;line-height:1.75">' +
            '<span style="width:7px;height:7px;border-radius:2px;flex:0 0 7px;background:' + it.color + '"></span>' +
            '<span style="color:' + p.text2 + '">' + it.seriesName + '</span>' +
            '<b style="margin-left:auto;font-variant-numeric:tabular-nums">' + fmtYuan(v) + '</b></div>';
        }).join('');
        /* 同比：把去年同月的支出/收入补一行，比完还能直接看到基数是多少。
           v1.18.0 隐私：范围是「支出」时不提收入、也不提结余。 */
        var expOnly = state.trendScope === 'expense';
        var yoyLine = '';
        if (yoyMap) {
          var ly = yoyMap[row.key - 12];
          yoyLine = ly
            ? '<div style="margin-top:4px;padding-top:4px;border-top:1px dashed ' + p.border +
              ';color:' + p.muted + '">去年同月 支出 ' + fmtYuan(ly.e) +
              (expOnly ? '' : ' · 收入 ' + fmtYuan(ly.i)) + '</div>'
            : '<div style="margin-top:4px;padding-top:4px;border-top:1px dashed ' + p.border +
              ';color:' + p.muted + '">去年同月无记录</div>';
        }
        return '<div style="font-weight:700;margin-bottom:5px">' + row.year + ' 年 ' + row.month + ' 月</div>' +
          body +
          (expOnly ? '' :
            '<div style="margin-top:4px;padding-top:4px;border-top:1px dashed ' + p.border +
            ';color:' + p.muted + '">结余 ' + fmtYuan(row.balance) + '</div>') + yoyLine;
      }
    });
    o.xAxis = catAxis(p, labels, {
      boundaryGap: state.trendScope !== 'income',
      axisLabel: {
        /* v1.12.12：写死 interval:0 在手机（362px）里会让 10/11/12 月叠在一起，
           改成按卡宽算：桌面 8 列（777px）仍是 0，手机自动隔一个显示。 */
        color: p.muted, fontSize: 10, fontFamily: p.font,
        interval: labelInterval('chartTrend', labels.length, 34),
        /* 12 格挤在 380px 里，写「26/11」会一根贴一根；改成一月一个「11月」，
           年份交给副标题。近 12 月那档的第一格补上「25/12」，把起点年份说清。 */
        formatter: function (v, i) {
          var row = rows[i];
          if (!row) return v;
          if (i === 0 && !isYear) return String(row.year).slice(2) + '/' + row.month;
          return row.month + '月';
        }
      }
    });
    if (dual) {
      o.yAxis = [
        valAxis(p, {
          position: 'left',
          /* 柱顶要写数字，顶格会贴边；按支出的 1.3 倍收口，柱子高度差才拉得开 */
          max: expMax > 0 ? Math.ceil(expMax * 1.3 / 100) * 100 : undefined,
          axisLabel: { color: withAlpha(p.expense, .85), fontSize: 10, fontFamily: p.font, formatter: fmtAxis }
        }),
        valAxis(p, {
          position: 'right',
          max: incMax > 0 ? Math.ceil(incMax * 1.2 / 1000) * 1000 : undefined,
          axisLabel: { color: withAlpha(p.income, .85), fontSize: 10, fontFamily: p.font, formatter: fmtAxis },
          splitLine: { show: false }
        })
      ];
    } else {
      o.yAxis = valAxis(p);
    }
    /* 不挂 inside dataZoom：它会拦截 wheel 并 preventDefault，
       鼠标停在趋势图上时整页滚不动。现在固定 12 格，本来也不需要缩放。 */
    o.dataZoom = [];
    o.series = series;
    /* 先铺小结再画图：容器的最终高度是由这块决定的，晚一步 echarts 就会
       按旧高度开画布，底部那排月份刻度会被裁掉。 */
    renderTrendSum(p, rows, expAvg);
    setOpt('chartTrend', o);
    lastTrendRows = rows;
    bindAxisClick('chartTrend', function (idx) { jumpMonthFromRow(lastTrendRows[idx]); });
    var sub = $('trendSub');
    if (sub) {
      var scopeText = state.trendScope === 'income' ? '收入' : state.trendScope === 'expense' ? '支出' : '收支';
      sub.textContent = (isYear ? rows[0].year + ' 年 · ' + rows.length + ' 个月' : '近 12 个月') + ' · ' + scopeText + '按月汇总';
    }
  }

  /* 体重 · 月度对比（v1.15.0 建，v1.15.1 换成折线 + 面积）。
     日曲线回答「这一个月怎么走的」，月均线回答「月与月差多少」——
     四年的记录铺在一条时间轴上时，只有后者一眼读得出趋势。
     没有记录的月份不删、留一个 null 空位让线断开，
     这样「中间断了两个月」也看得出来，不会补一段假的下降。 */
  function renderWeightMonth(p, w, keys) {
    var bucket = {};
    keys.forEach(function (k) {
      var v = Number(w[k]);
      if (!isFinite(v)) return;
      var m = k.slice(0, 7), b = bucket[m];
      if (!b) { bucket[m] = { sum: v, n: 1, lo: v, hi: v }; return; }
      b.sum += v; b.n++;
      if (v < b.lo) b.lo = v;
      if (v > b.hi) b.hi = v;
    });
    var have = Object.keys(bucket).sort(), rows = [], capped = false;
    if (have.length) {
      var y0 = Number(have[0].slice(0, 4)), m0 = Number(have[0].slice(5));
      var y1 = Number(have[have.length - 1].slice(0, 4)), m1 = Number(have[have.length - 1].slice(5));
      var seq = [];
      for (var yy = y0, mm = m0; (yy < y1 || (yy === y1 && mm <= m1)) && seq.length < 96;) {
        seq.push(yy + '-' + pad2(mm));
        if (++mm > 12) { mm = 1; yy++; }
      }
      /* 全部年份时只画最近 24 个月：48 根柱挤在 256px 高、五百来像素宽的格子里读不出东西 */
      if (state.weightYear === 'all' && seq.length > 24) { seq = seq.slice(seq.length - 24); capped = true; }
      rows = seq.map(function (k) {
        var b = bucket[k];
        return b ? { m: k, avg: round(b.sum / b.n), n: b.n, lo: round(b.lo), hi: round(b.hi) } : { m: k, avg: null };
      });
    }
    var valid = rows.filter(function (r) { return r.avg !== null; });
    var avgAll = valid.length ? valid.reduce(function (a, r) { return a + r.avg; }, 0) / valid.length : 0;
    var sub = $('weightSub');
    if (sub) {
      if (!valid.length) sub.textContent = '在天页「体重」里记下第一条';
      else {
        var t = (capped ? '近 ' : '') + valid.length + ' 个月 · 月均 ' + avgAll.toFixed(1) + ' kg';
        if (valid.length > 1) {
          var last = valid[valid.length - 1], prev = valid[valid.length - 2];
          var d = last.avg - prev.avg;
          var gap = (Number(last.m.slice(0, 4)) * 12 + Number(last.m.slice(5))) -
                    (Number(prev.m.slice(0, 4)) * 12 + Number(prev.m.slice(5)));
          t += ' · ' + (gap === 1 ? '较上月' : '较 ' + Number(prev.m.slice(5)) + ' 月') +
            ' ' + (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(1) + ' kg';
        }
        sub.textContent = t;
      }
    }
    var multiYear = rows.length > 1 && rows[0].m.slice(0, 4) !== rows[rows.length - 1].m.slice(0, 4);
    var labels = rows.map(function (r) {
      return multiYear ? r.m.slice(2, 4) + '.' + r.m.slice(5) : Number(r.m.slice(5)) + '月';
    });
    var o = baseOption(p);
    o.grid = { left: 6, right: 30, top: 30, bottom: 6, containLabel: true };
    o.tooltip = tooltipCommon(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: withAlpha(p.muted, .09) } },
      formatter: function (ps) {
        if (!ps || !ps.length) return '';
        var r = rows[ps[0].dataIndex];
        if (!r || r.avg === null) return '';
        var mlabel = r.m.slice(0, 4) + ' 年 ' + Number(r.m.slice(5)) + ' 月';
        return '<div style="font-weight:700;margin-bottom:3px">' + mlabel + '</div>' +
          '<span style="color:' + p.primary + '">●</span> 月均 <b>' + r.avg.toFixed(1) + ' kg</b>' +
          '<div style="color:' + p.muted + ';font-size:11px;margin-top:2px">' +
          r.n + ' 次称重 · ' + r.lo.toFixed(1) + '～' + r.hi.toFixed(1) + ' kg</div>';
      }
    });
    o.xAxis = catAxis(p, labels, {
      axisLabel: {
        color: p.muted, fontSize: 10.5, fontFamily: p.font,
        interval: labelInterval('chartWeight', labels.length, 38), hideOverlap: true
      }
    });
    o.yAxis = valAxis(p, {
      scale: true,
      min: function (v) { return Math.floor(v.min - 1); },
      max: function (v) { return Math.ceil(v.max + 1); },
      axisLabel: { color: p.muted, fontSize: 10.5, fontFamily: p.font, formatter: function (v) { return v.toFixed(0); } }
    });
    o.series = [{
      name: '月均体重', type: 'line', smooth: .34,
      symbol: 'circle', symbolSize: 7, showSymbol: rows.length <= 26,
      /* 空月是 null，线在这里断开 —— 断档看得见，也不编一段假的下坡 */
      data: rows.map(function (r, i) {
        var isLast = i === rows.length - 1 && r.avg !== null;
        return {
          value: r.avg,
          symbolSize: isLast ? 10 : 7,
          itemStyle: isLast
            ? { color: p.primary, borderColor: p.surface, borderWidth: 2.5,
                shadowBlur: 16, shadowColor: withAlpha(p.primary, .6) }
            : { color: p.primary, borderColor: p.surface, borderWidth: 2 },
          label: isLast ? { show: false } : undefined
        };
      }),
      lineStyle: {
        width: 3, color: p.primary,
        shadowBlur: 14, shadowColor: withAlpha(p.primary, .32), shadowOffsetY: 6
      },
      areaStyle: { color: gradV(withAlpha(p.primary, .3), withAlpha(p.primary, 0)) },
      label: {
        /* 一个数字约 22px，一根柱摊不到 20px 就别标（画 24 个月时就是这样） */
        show: valid.length <= 13 &&
          ((($('chartWeight') || {}).offsetWidth || 640) / Math.max(1, rows.length)) >= 20,
        position: 'top', distance: 6,
        color: p.text2, fontSize: 10.5, fontWeight: 700, fontFamily: p.font,
        formatter: function (d) {
          return d.value === null || d.value === undefined ? '' : Number(d.value).toFixed(1);
        }
      },
      /* 末点单独放大 + 光晕，数值用 endLabel 写在右边，别的点不再重复标 */
      endLabel: {
        show: valid.length > 0, distance: 8,
        formatter: function (d) {
          return d.value === null || d.value === undefined ? '' : Number(d.value).toFixed(1);
        },
        color: p.primary, fontSize: 11, fontWeight: 700, fontFamily: p.font
      },
      emphasis: { focus: 'series', scale: 1.35 },
      markLine: valid.length > 1 ? {
        silent: true, symbol: 'none',
        lineStyle: { type: 'dashed', color: p.muted, width: 1, opacity: .7 },
        label: { formatter: '均 ' + avgAll.toFixed(1) + ' kg', color: p.muted, fontSize: 10, position: 'insideEndTop' },
        data: [{ yAxis: avgAll }]
      } : undefined
    }];
    o.graphic = valid.length ? [] : [{
      type: 'text', left: 'center', top: 'middle',
      style: { text: '还没有体重记录\n在天页「体重」里记下第一条', fill: p.muted,
        fontSize: 12, lineHeight: 20, textAlign: 'center', fontFamily: p.font }
    }];
    setOpt('chartWeight', o);
  }
  /* 体重记录：按日期升序的折线 + 平均线。数据来自 state.store.weights，
     与账目共用同一份 localStorage / 云同步快照。 */
  function renderWeight(p) {
    var w = state.store.weights || {};
    var allKeys = Object.keys(w).filter(function (k) {
      return /^\d{4}-\d{2}-\d{2}$/.test(k) && isFinite(Number(w[k]));
    }).sort();
    var wy = $('weightYear');
    if (wy) {
      var yrs = [];
      allKeys.forEach(function (k) { var y = Number(k.slice(0, 4)); if (yrs.indexOf(y) < 0) yrs.push(y); });
      var curWY = new Date().getFullYear();
      if (yrs.indexOf(curWY) < 0) yrs.push(curWY);
      yrs.sort(function (a, b) { return b - a; });
      var wsig = 'all,' + yrs.join(',');
      if (wy.dataset.sig !== wsig) {
        wy.dataset.sig = wsig;
        wy.innerHTML = '<span class="seg-ind" aria-hidden="true"></span>' +
          ['all'].concat(yrs).map(function (y) {
            return '<button type="button" data-wy="' + y + '" class="' + (String(state.weightYear) === String(y) ? 'is-active' : '') + '">' +
              (y === 'all' ? '全部' : y) + '</button>';
          }).join('');
        setSegActive(wy, 'data-wy', state.weightYear);
      }
    }
    var keys = allKeys.filter(function (k) {
      return state.weightYear === 'all' || k.slice(0, 4) === String(state.weightYear);
    });
    /* v1.15.0：明细 = 日曲线，月度 = 每月一根柱比月均 */
    if (state.weightMode === 'month') { renderWeightMonth(p, w, keys); return; }
    var vals = keys.map(function (k) { return Number(w[k]); });
    var ts = keys.map(function (k) { return new Date(k + 'T00:00:00').getTime(); });
    /* 隔了 45 天以上的两笔之间插一个空点，把线断开。
       否则 2023-11 到 2024-08 那段 256 天的空档会被画成一条缓慢下滑的假曲线 */
    var pts = [], ptKeys = [];
    keys.forEach(function (k, i) {
      if (i && ts[i] - ts[i - 1] > 45 * 864e5) { pts.push([(ts[i] + ts[i - 1]) / 2, null]); ptKeys.push(''); }
      pts.push([ts[i], vals[i]]); ptKeys.push(k);
    });
    var sub = $('weightSub');
    if (sub) {
      if (!keys.length) sub.textContent = '在天页「体重」里记下第一条';
      else {
        var first = vals[0], last = vals[vals.length - 1];
        var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
        var diff = last - first;
        sub.textContent = keys.length + ' 条 · 最新 ' + last.toFixed(1) + ' kg · 区间 ' +
          lo.toFixed(1) + '～' + hi.toFixed(1) + ' kg · 较首次 ' +
          (diff >= 0 ? '+' : '−') + Math.abs(diff).toFixed(1) + ' kg';
      }
    }
    var spanDays = ts.length > 1 ? (ts[ts.length - 1] - ts[0]) / 864e5 : 0;
    var o = baseOption(p);
    o.grid = { left: 6, right: 14, top: 22, bottom: 6, containLabel: true };
    o.tooltip = tooltipCommon(p, {
      trigger: 'axis',
      axisPointer: { type: 'line', lineStyle: { color: withAlpha(p.primary, .45) } },
      /* 横轴只写 MM-DD 省地方，但 tooltip 必须给出完整年月日，
         否则跨年对比时看不出是哪一年 */
      formatter: function (ps) {
        if (!ps || !ps.length) return '';
        var i = ps[0].dataIndex;
        var k = ptKeys[i] || '';
        var v = Array.isArray(ps[0].value) ? ps[0].value[1] : ps[0].value;
        var d = new Date(k + 'T00:00:00');
        var wd = isNaN(d.getTime()) ? '' : ' 周' + '日一二三四五六'.charAt(d.getDay());
        return (k ? '<div style="font-weight:700;margin-bottom:3px">' + k + wd + '</div>' : '') +
          '<span style="color:' + p.primary + '">●</span> 体重 <b>' + Number(v).toFixed(1) + ' kg</b>';
      }
    });
    /* 横轴改走时间轴：2022-08 到 2026-10 跨了四年多，MM-DD 挤在一起分不清是哪一年。
       时间轴自己挑刻度，标签统一写成 25.03 这种「年.月」 */
    o.xAxis = {
      type: 'time', boundaryGap: false,
      /* v1.12.12：time 轴默认挑 7 天档，40 条记录（40 天）就印出 7 个刻度，
         标签还全是重复的「26.10」。两个约束：刻度间隔下限 10 天（短跨度只剩
         3~4 个刻度），标签格式按跨度切 —— 长跨度仍用「年.月」，短跨度改「月.日」。 */
      /* v1.12.13：只有 30~40 天时 ECharts 会退到「月」这一档，只剩 1~2 个刻度；
         上限 5 个、下限 10 天，按跨度算，日历短的也有 4 个左右。 */
      splitNumber: 4, minInterval: Math.max(10, Math.ceil(spanDays / 5)) * 864e5,
      axisLine: { lineStyle: { color: p.border } }, axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: {
        color: p.muted, fontSize: 10.5, fontFamily: p.font, hideOverlap: true,
        formatter: function (v) {
          var d = new Date(v);
          if (spanDays > 400) {
            return String(d.getFullYear()).slice(2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2);
          }
          return (d.getMonth() + 1) + '.' + d.getDate();
        }
      }
    };
    o.yAxis = valAxis(p, {
      scale: true,
      min: function (v) { return Math.floor(v.min - 1); },
      max: function (v) { return Math.ceil(v.max + 1); },
      axisLabel: { color: p.muted, fontSize: 10.5, fontFamily: p.font, formatter: function (v) { return v.toFixed(0); } }
    });
    var avg = vals.length ? vals.reduce(function (a, b) { return a + b; }, 0) / vals.length : 0;
    o.series = [{
      name: '体重', type: 'line', smooth: .34, symbol: 'circle', symbolSize: 7,
      showSymbol: vals.length <= 40, data: pts,
      lineStyle: { width: 2.6, color: p.primary },
      itemStyle: { color: p.primary, borderColor: p.surface, borderWidth: 2 },
      areaStyle: { color: gradV(withAlpha(p.primary, .26), withAlpha(p.primary, 0)) },
      markLine: vals.length ? {
        silent: true, symbol: 'none',
        lineStyle: { type: 'dashed', color: p.muted, width: 1, opacity: .7 },
        label: { formatter: '均 ' + avg.toFixed(1) + ' kg', color: p.muted, fontSize: 10, position: 'insideEndTop' },
        data: [{ yAxis: avg }]
      } : undefined
    }];
    o.graphic = keys.length ? [] : [{
      type: 'text', left: 'center', top: 'middle',
      style: { text: '还没有体重记录\n在天页「体重」里记下第一条', fill: p.muted,
        fontSize: 12, lineHeight: 20, textAlign: 'center', fontFamily: p.font }
    }];
    setOpt('chartWeight', o);
  }

  /* v1.0.40：支出构成自己的年度筛选。全局那枚 yearSwitch 在当前页面
     根本没有挂载点，不能指望它；这里给这张卡一条独立的年份条。 */
  function fillDonutYears() {
    var box = $('donutYear'); if (!box) return;
    /* v1.24.0：年份现算（含今年与本地新增），不再让 2027 被漏掉 */
    var years = dataYears().slice().reverse();
    if (state.donutYear !== 'all' && years.indexOf(Number(state.donutYear)) < 0) {
      state.donutYear = years.length ? years[0] : 'all';
    }
    var sig = state.donutYear + '|' + years.join(',');
    if (box.dataset.sig === sig) return;
    box.dataset.sig = sig;
    var ys = ['all'].concat(years);
    box.innerHTML = '<span class="seg-ind" aria-hidden="true"></span>' +
      ys.map(function (y) {
        return '<button type="button" data-dy="' + y + '" class="' + (String(state.donutYear) === String(y) ? 'is-active' : '') + '">' +
          (y === 'all' ? '全部' : y) + '</button>';
      }).join('');
    /* v1.0.63：段数必须按实际年份写进 --seg-n。否则沿用默认 3 列，
       6 个年份按钮会换行成两行，点一下才被 bindSeg 重设回一行。 */
    box.style.setProperty('--seg-n', String(ys.length));
    setSegActive(box, 'data-dy', state.donutYear);
  }
  function bindDonutYear() {
    bindSeg($('donutYear'), 'data-dy', function (v) {
      state.donutYear = v;
      renderCharts('overview', 'instant');
    });
  }
  function bindDonutMode() {
    bindSeg($('donutMode'), 'data-dm', function (v) {
      state.donutMode = v;
      renderCharts('overview', 'instant');
    });
  }

  /* v1.0.97：趋势图的年份条。段数 = 「近 12 月」+ 数据里出现过的年份，
     全部只有一年的账本也能用（两颗按钮，滑块不会跑出边界）。
     默认选「近 12 月」：它跨年，又固定 12 根柱，柱顶数字排得开。 */
  function fillTrendYears() {
    var box = $('trendYear'); if (!box) return;
    var years = dataYears().slice().reverse();
    var sig = years.join(',');
    if (box.dataset.sig === sig && box.__segUsed) return;
    box.dataset.sig = sig;
    box.__segUsed = 1;
    var ys = ['12m'].concat(years);
    box.innerHTML = '<span class="seg-ind" aria-hidden="true"></span>' +
      ys.map(function (y) {
        return '<button type="button" data-ty="' + y + '"' +
          (String(state.trendRange) === String(y) ? ' class="is-active"' : '') + '>' +
          (y === '12m' ? '近12月' : y) + '</button>';
      }).join('');
    box.style.setProperty('--seg-n', String(ys.length));
    setSegActive(box, 'data-ty', state.trendRange);
  }
  function bindTrendYear() {
    bindSeg($('trendYear'), 'data-ty', function (v) {
      state.trendRange = v;
      renderTrend(palette());
    });
  }

  /* 支出构成 · 月度 / 年度热力矩阵（v1.16.1）：行是分类，列是月份或年份。
     月度档读「这一年每个月花了多少」；年份切到「全部」时列换成有记录的年份，
     读「这几年各分类怎么变」—— 两种读法共用同一张表，只是列的口径不同。
     每格一个色块：底色就是筛选条上那颗按钮的颜色（同一份 --cat-* 令牌），
     深浅 = 该格 ÷ 本分类最贵那个月，热度 1 原样是分类色，见 heatTint。
     最贵那月铺原色 + 一圈白色绕边流光（照抄月历「今天」那两条对跑的光带）；
     点任意一格 = 跳到「账单」里那个月、那个分类。
     金额一律写全（¥12,345），不做 1.5k / 1.4万 缩写。 */
  function renderDonutMonths(p, el) {
    var byYear = state.donutYear === 'all';
    var recs = scopeRecords().filter(function (r) { return r.type === 'expense'; });
    var cols = [], i;
    if (byYear) {
      var ys = [];
      recs.forEach(function (r) {
        var y = Number(r.year);
        if (y && ys.indexOf(y) < 0) ys.push(y);
      });
      ys.sort(function (a, b) { return a - b; });
      cols = ys.map(function (y) { return String(y); });
    } else {
      for (i = 1; i <= 12; i++) cols.push(String(state.donutYear) + '-' + pad2(i));
    }
    /* 落在这些列之外的记录不参与，免得污染合计 */
    var inRange = {};
    cols.forEach(function (m) { inRange[m] = {}; });
    recs.forEach(function (r) {
      var k = byYear ? String(r.year) : String(r.date || '').slice(0, 7);
      if (!inRange[k]) return;
      var c = r.category || '其它';
      inRange[k][c] = (inRange[k][c] || 0) + r.amount;
    });
    var cats = EXPENSE_CATS.filter(function (c) {
      return cols.some(function (m) { return (inRange[m][c] || 0) > 0; });
    });
    if (!cats.length) {
      el.innerHTML = '<div class="spend-empty"><svg class="empty-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h16l-1.5 12h-13z"/><path d="M9 8V5a3 3 0 0 1 6 0v3"/></svg>' +
        (byYear ? '还没有支出记录' : '这一年还没有支出记录') + '</div>';
      return;
    }
    var colors = catColors(p), idx = {};
    EXPENSE_CATS.forEach(function (c, k) { idx[c] = k; });
    var colTotals = cols.map(function (m) {
      return cats.reduce(function (a, c) { return a + (inRange[m][c] || 0); }, 0);
    });
    var grand = colTotals.reduce(function (a, b) { return a + b; }, 0);
    var catTotals = {};
    cats.forEach(function (c) {
      catTotals[c] = cols.reduce(function (a, m) { return a + (inRange[m][c] || 0); }, 0);
    });
    /* v1.18.4：月均只摊到「已经过完的月份」—— 看今年时还没到的月份不参与除数
       （今天 4 月就 ÷ 4，不再 ÷ 12）；往年整年 ÷ 12；「全部」档把每年各自已过月份加起来。 */
    var nowD = new Date(), curY = nowD.getFullYear(), curM = nowD.getMonth() + 1;
    var passedMonths = function (y) {
      return y < curY ? 12 : (y === curY ? curM : 0);
    };
    var monthN = byYear
      ? cols.reduce(function (a, y) { return a + passedMonths(Number(y)); }, 0)
      : passedMonths(Number(state.donutYear));
    monthN = Math.max(1, monthN);
    var avgLabel = byYear ? '全期月均'
      : (Number(state.donutYear) === curY ? '今年月均（仅计已过 ' + curM + ' 个月）' : state.donutYear + ' 年月均');
    var catAvg = {};
    cats.forEach(function (c) { catAvg[c] = catTotals[c] / monthN; });
    var labels = cols.map(function (m) {
      return byYear ? m : Number(m.slice(5)) + '月';
    });
    var fullLabels = cols.map(function (m) {
      return byYear ? m + ' 年' : state.donutYear + ' 年 ' + Number(m.slice(5)) + ' 月';
    });
    /* 热力矩阵：每格一个色块，底色＝筛选条上该分类的颜色，深浅 = 该格 ÷ 本分类最贵那一个月；
       最贵那月铺原色、绕一圈流光 —— 一行里最饱和的那个块就是「单项消费最高的月」，
       不用读数字也能定位。色条与百分比一并撤掉：一张表只讲一件事，谁在哪个月最烫。
       数字仍写全，tooltip 里补占比。格子挂了 data-mi / data-cat，点一下就下钻到该月该类。 */
    var rowMax = {}, rowFlat = {};
    cats.forEach(function (c) {
      var vs = cols.map(function (m) { return inRange[m][c] || 0; }).filter(function (v) { return v > 0; });
      var hi = Math.max.apply(null, vs.concat([0]));
      var lo = Math.min.apply(null, vs.concat([hi]));
      rowMax[c] = hi;
      /* 整行一样多（房租这类固定支出）时没有「最贵的月」，别让满行都实色 */
      rowFlat[c] = vs.length > 1 && hi === lo;
    });
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    /* 撞色字：浅色主题白、暗色主题深墨（跟 --on-heat 同一套口径） */
    var ink = { text: p.text, deep: dark ? '#052018' : '#ffffff' };
    function heatTd(v, c, k) {
      if (!v) return '<td class="dm-cell"><span class="dm-dash">·</span></td>';
      var r = rowMax[c] ? v / rowMax[c] : 0;
      var peak = !rowFlat[c] && v === rowMax[c];
      /* 底色就是筛选条上那颗按钮的颜色，深浅跟热度走（见 heatTint） */
      var tint = heatTint(colors[idx[c]], r, dark, ink);
      var rgb = parseColor(colors[idx[c]]) || [128, 128, 128];
      return '<td class="dm-cell">' +
        '<div class="dm-heat' + (peak ? ' is-peak' : '') + (tint.deep ? ' is-deep' : '') +
        '" data-mi="' + k + '" data-cat="' + esc(c) + '"' +
        ' style="--cc:' + tint.fill + ';--cr:' + rgb.join(' ') + '"' +
        ' title="' + fullLabels[k] + ' · ' + c + ' ¥' + fmtNum(v) +
        ' · 占当月 ' + pctText(colTotals[k] ? v / colTotals[k] * 100 : 0) + ' · 点开看这一类">' +
        '<b>' + fmtNum(v) + '</b></div></td>';
    }
    /* 月均列也不进热力尺：它是整行合计摊到每个月的数，不是某个月 */
    function avgTd(v, c) {
      return '<td class="dm-avg" data-cat="' + esc(c || '') + '" title="' + avgLabel +
        (c ? ' · ' + esc(c) : '') + ' ¥' + fmtNum(v) + '（合计 ÷ ' + monthN + ' 个月）' +
        (c ? ' · 点开看这一类最贵的月' : ' · 点开看全表') + '"><b>' + fmtNum(v) + '</b></td>';
    }
    /* 合计列 / 合计行不进热力尺（它们不是「某个月」），只给淡底和数字 */
    function sumTd(v, pct, c, mi) {
      return '<td class="dm-total" data-cat="' + esc(c || '') + '"' +
        (mi === undefined ? '' : ' data-mi="' + mi + '"') +
        ' title="占全表 ' + pctText(pct) + ' · 点开看' +
        (mi !== undefined ? '这个月' : (c ? '这一类' : '全表')) + '"><b>' + fmtNum(v) + '</b></td>';
    }
    /* 表头第二行：按每列合计定高的一组迷你柱，与下面每一列严格对齐 ——
       热力块看「某个分类哪个月最烫」，这排柱看「哪个月整体最贵」 */
    var maxCol = Math.max.apply(null, colTotals.concat([1]));
    /* v1.18.2：汇总列（月均 / 合计）挪到分类右边、月份前面，列序 = 分类 | 月均 | 合计 | 1月…。
       截图只截左侧三列就能读全汇总，不必横跨十二个月；桌面端三列 sticky 留在左边。 */
    /* v1.18.3：表格 height:100% 吃满卡片高度，多余高度摊给 tbody 行。但 1～3 个分类有数时
       行数太少，拉满会把单行撑成一块巨砖 —— 稀疏档退回自然行高、整表垂直居中 */
    var sparse = cats.length < 4 ? ' is-sparse' : '';
    var h = '<div class="dm-wrap"><table class="dm-table' + (byYear ? ' is-years' : '') + sparse +
      '"><colgroup><col class="dm-col-cat"><col class="dm-col-avg"><col class="dm-col-sum">' +
      '<col span="' + cols.length + '"></colgroup>' +
      '<thead><tr class="dm-mon">' +
      '<th class="dm-corner" rowspan="2">分类</th>' +
      '<th class="dm-avg" rowspan="2" title="' + avgLabel + ' · 每个分类合计 ÷ ' + monthN + ' 个月 · 点开看全表">月均</th>' +
      '<th class="dm-total" rowspan="2" title="点开看全表">合计</th>' +
      cols.map(function (m, k) {
        return '<th class="dm-m" data-mi="' + k + '" title="' + fullLabels[k] +
          ' · 合计 ' + fmtYuan(colTotals[k]) + '">' + labels[k] + '</th>';
      }).join('') +
      '</tr><tr class="dm-barhead">' +
      colTotals.map(function (t, k) {
        /* 空列不画柱 —— 给它 3px 的保底高度反而像「有记录」 */
        var bar = t ? '<span style="height:' +
          Math.max(3, Math.round(t / maxCol * 100)) + '%"></span>' : '';
        return '<th class="dm-sp" data-mi="' + k + '" title="' + fullLabels[k] +
          ' · 合计 ' + fmtYuan(t) + '">' + bar + '</th>';
      }).join('') + '</tr></thead><tbody>';
    cats.forEach(function (c) {
      h += '<tr data-cat="' + esc(c) + '"><th class="dm-cat" data-cat="' + esc(c) + '"><span class="dm-dot" style="--dot:' +
        colors[idx[c]] + '"></span>' + esc(c) + '</th>';
      h += avgTd(catAvg[c], c) + sumTd(catTotals[c], grand ? catTotals[c] / grand * 100 : 0, c);
      cols.forEach(function (m, k) { h += heatTd(inRange[m][c] || 0, c, k); });
      h += '</tr>';
    });
    h += '</tbody><tfoot><tr><th class="dm-cat">合计</th>';
    h += avgTd(grand / monthN, '') + sumTd(grand, 100);
    cols.forEach(function (m, k) {
      h += sumTd(colTotals[k], grand ? colTotals[k] / grand * 100 : 0, '', k);
    });
    h += '</tr></tfoot></table></div>';
    el.innerHTML = h;

    var sub = $('donutSub');
    function defaultSub() {
      if (sub) sub.textContent = byYear
        ? '一行一个分类 · 一列一年 · 金额单位元 · 点一格看该年这一类'
        : '一行一个分类 · 一列一个月 · 金额单位元 · 点一格看该月这一类';
    }
    function clearOn() {
      Array.prototype.forEach.call(el.querySelectorAll('.is-on'), function (n) { n.classList.remove('is-on'); });
    }
    /* 点一个色块 = 直接下钻（v1.16.1）：跳到「账单」里那个月、那个分类。
       上一版是留在原地把该格选中、其它压暗，读完还得再点一次取消；
       用户要的是往下走，不是原地看。年档（列＝年份）落到那一整年。
       跨视图跳转由 jumpToDetail 统一收口：筛选条、粒度、日历都会跟着同步。 */
    Array.prototype.forEach.call(el.querySelectorAll('.dm-heat[data-mi]'), function (bx) {
      bx.addEventListener('click', function (ev) {
        /* 不拦的话点一格会连整行一起亮 */
        ev.stopPropagation();
        var c = bx.getAttribute('data-cat');
        var m = cols[Number(bx.getAttribute('data-mi'))];
        if (!c || !m) return;
        if (byYear) {
          jumpToDetail({ reset: true, category: c, scale: 'year', year: Number(m), month: 1 });
        } else {
          jumpToDetail({ reset: true, category: c, scale: 'month', year: state.donutYear, month: Number(m.slice(5)) });
        }
      });
    });

    Array.prototype.forEach.call(el.querySelectorAll('tr[data-cat]'), function (row) {
      row.addEventListener('click', function () {
        var c = row.getAttribute('data-cat');
        clearOn();
        row.classList.add('is-on');
        /* 行内最贵那一列 —— 和实色块同一个判定，文案和视觉必须指同一格 */
        var pk = 0;
        cols.forEach(function (m, k) {
          if ((inRange[m][c] || 0) > (inRange[cols[pk]][c] || 0)) pk = k;
        });
        var pkv = inRange[cols[pk]][c] || 0;
        if (sub) sub.textContent = byYear
          ? c + ' · 全期 ¥' + fmtNum(catTotals[c]) + ' · 最贵 ' + labels[pk] + ' ¥' + fmtNum(pkv)
          : c + ' · 全年 ¥' + fmtNum(catTotals[c]) + ' · 最贵 ' + labels[pk] + ' ¥' + fmtNum(pkv);
      });
    });
    Array.prototype.forEach.call(el.querySelectorAll('th.dm-m, th.dm-sp'), function (th) {
      th.addEventListener('click', function () {
        var k = Number(th.getAttribute('data-mi'));
        clearOn();
        /* 表头两行（列名 + 迷你柱）一起亮，再给整列格子打标 */
        Array.prototype.forEach.call(el.querySelectorAll('thead th[data-mi="' + k + '"]'), function (n) {
          n.classList.add('is-on');
        });
        Array.prototype.forEach.call(el.querySelectorAll('tbody tr'), function (row) {
          /* v1.18.2 列序：0 分类、1 月均、2 合计，月份从第 3 格起 */
          var td = row.children[k + 3];
          if (td) td.classList.add('is-on');
        });
        var ft = el.querySelector('tfoot tr').children[k + 3];
        if (ft) ft.classList.add('is-on');
        var top = cats.slice().sort(function (a, b) {
          return (inRange[cols[k]][b] || 0) - (inRange[cols[k]][a] || 0);
        })[0];
        if (sub) sub.textContent = fullLabels[k] + ' · 合计 ¥' + fmtNum(colTotals[k]) +
          (top && colTotals[k] ? ' · ' + top + ' 占 ' + pctText((inRange[cols[k]][top] || 0) / colTotals[k] * 100) : '');
      });
    });
    /* v1.18.8：月均 / 合计 / 月份表头 / 分类名也都能下钻。
       之前只有色块可点，点月均只会高亮整行 —— 用户以为「只支持单层跳转」。
       月均落到该分类最贵那一个月（有明确的对应月份），合计落到全表或该分类，
       月份表头 / 月份合计落到该月；都由 jumpToDetail 统一收口，可连续下钻。 */
    function peakMonthOf(c) {
      var best = '', bv = -1;
      cols.forEach(function (m) { var v = inRange[m][c] || 0; if (v > bv) { bv = v; best = m; } });
      return best;
    }
    Array.prototype.forEach.call(el.querySelectorAll(
      'th.dm-cat[data-cat], td.dm-avg[data-cat], td.dm-total[data-cat], td.dm-total[data-mi],' +
      'th.dm-m[data-mi], th.dm-sp[data-mi], th.dm-avg, th.dm-total'), function (node) {
      node.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var mi = node.getAttribute('data-mi'), c = node.getAttribute('data-cat') || '';
        var o = { reset: true };
        if (mi !== null) {
          var m = cols[Number(mi)]; if (!m) return;
          if (byYear) { o.scale = 'year'; o.year = Number(m); o.month = 1; }
          else { o.scale = 'month'; o.year = Number(m.slice(0, 4)); o.month = Number(m.slice(5)); }
          o.label = '已跳转：' + fullLabels[Number(mi)];
        } else if (c) {
          o.category = c;
          if (node.classList.contains('dm-avg')) {
            var pk = peakMonthOf(c);
            if (pk) { o.scale = 'month'; o.year = Number(pk.slice(0, 4)); o.month = Number(pk.slice(5)); }
          }
          o.label = '已筛选：' + c;
        } else {
          o.label = '已打开全部账单';
        }
        jumpToDetail(o);
      });
    });
    defaultSub();
  }

  /* 支出构成：HTML 金额榜。右上角「金额 / 占比」切换两种读法，
     条目本身仍可点，跳到对应分类的日历明细。 */
  /* #12 占比随时间：每月各分类支出占比，堆叠面积到 100% —— 恢复第一版 */
  function renderDonutTrend(p, el) {
    var recs = scopeRecords().filter(function (r) {
      return r.type === 'expense' && (state.donutYear === 'all' || String(r.year) === String(state.donutYear));
    });
    var byMonth = {};
    recs.forEach(function (r) {
      var m = String(r.date || '').slice(0, 7);
      if (!m) return;
      if (!byMonth[m]) byMonth[m] = {};
      var c = r.category || '其它';
      byMonth[m][c] = (byMonth[m][c] || 0) + r.amount;
    });
    var months = Object.keys(byMonth).sort();
    if (months.length < 2) {
      el.innerHTML = '<div class="spend-empty"><svg class="empty-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h16l-1.5 12h-13z"/><path d="M9 8V5a3 3 0 0 1 6 0v3"/></svg>至少两个月才有趋势</div>';
      return;
    }
    var cats = EXPENSE_CATS.filter(function (c) {
      return months.some(function (m) { return (byMonth[m][c] || 0) > 0; });
    });
    var colors = catColors(p);
    var idx = {}; EXPENSE_CATS.forEach(function (c, i) { idx[c] = i; });
    var series = cats.map(function (c) {
      return {
        name: c, type: 'line', stack: 'pct', smooth: true, symbol: 'none',
        lineStyle: { width: 0 },
        areaStyle: { opacity: .82, color: colors[idx[c]] },
        emphasis: { focus: 'series' },
        data: months.map(function (m) {
          var t = 0;
          cats.forEach(function (cc) { t += byMonth[m][cc] || 0; });
          return t ? round((byMonth[m][c] || 0) / t * 100) : 0;
        })
      };
    });
    setOpt('chartDonut', {
      backgroundColor: 'transparent',
      color: cats.map(function (c) { return colors[idx[c]]; }),
      animationDuration: chartAnimDur(),
      animationDurationUpdate: chartAnimUpdate(),
      textStyle: { fontFamily: p.font },
      tooltip: tooltipCommon(p, {
        trigger: 'axis',
        valueFormatter: function (v) { return Number(v).toFixed(1) + '%'; }
      }),
      legend: { bottom: 0, itemWidth: 9, itemHeight: 9, itemGap: 12, textStyle: { color: p.text2, fontSize: 10.5, fontFamily: p.font }, data: cats },
      grid: { left: 8, right: 12, top: 10, bottom: 34, containLabel: true },
      xAxis: catAxis(p, months.map(function (m) { return m.slice(5) + '月'; }), { axisLabel: { color: p.muted, fontSize: 10, fontFamily: p.font } }),
      yAxis: { type: 'value', max: 100, min: 0, axisLabel: { color: p.muted, fontSize: 10, formatter: '{value}%', fontFamily: p.font }, splitLine: { lineStyle: { color: p.border, type: 'dashed' } } },
      series: series
    });
    /* v1.18.8：占比走势同样能下钻 —— 之前这张图完全没绑点击。
       bindAxisClick 挂在容器上，renderDonut 重建实例后仍取到最新的 charts['chartDonut']。 */
    el.__trendMonths = months;
    bindAxisClick('chartDonut', function (idx) {
      var m = (el.__trendMonths || [])[idx]; if (!m) return;
      jumpToDetail({ reset: true, year: Number(m.slice(0, 4)), month: Number(m.slice(5)) });
    });
  }
  function catSparkSVG(vals, color) {
    var max = Math.max.apply(null, vals) || 1;
    var n = vals.length;
    var pts = vals.map(function (v, i) {
      var x = (n > 1 ? i / (n - 1) * 34 : 17);
      var y = 12 - (v / max) * 10;
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    return '<svg class="spend-spark" viewBox="0 0 34 12" preserveAspectRatio="none" aria-hidden="true">' +
      '<polyline points="' + pts + '" fill="none" stroke="' + color + '" stroke-width="1.3" ' +
      'stroke-linecap="round" stroke-linejoin="round" opacity=".9"/></svg>';
  }

  function renderDonut(p) {
    fillDonutYears();
    var data = catTotals(scopeRecords().filter(function (r) {
      return state.donutYear === 'all' || String(r.year) === String(state.donutYear);
    })).filter(function (d) { return d.value > 0; }).sort(function (a, b) { return b.value - a.value; });
    var el = $('chartDonut'); if (!el) return;
    try {
      var old = charts['chartDonut'];
      if (old) { old.dispose(); delete charts['chartDonut']; }
    } catch (e) { /* 还没建过实例 */ }
    el.classList.toggle('is-percent', state.donutMode === 'percent');
    /* v1.15.4：手机端 .chart 被钉死 270px，月度交叉表塞不进去 —— 给它一个标记，
       让窄屏样式单独把这张卡放高 */
    el.classList.toggle('is-months', state.donutMode === 'month');
    /* 趋势档画布没有内容撑高，容器会塌成 0×0 导致 ECharts 根本没实例化 ——
       这是「趋势图点不动」的真因，给个类名让 CSS 给它一个可用高度 */
    el.classList.toggle('is-trend', state.donutMode === 'trend');
    /* 副标题跟着口径走，别让人以为还在看排行榜 */
    var subEl = $('donutSub');
    if (subEl) subEl.textContent =
      state.donutMode === 'month'
        ? (state.donutYear === 'all' ? '一年一列 · 看各分类逐年变化' : '12 个月并排 · 看每月花了多少')
        :
      state.donutMode === 'trend' ? '12 个月占比走势' : '点击分类看日历';
    if (state.donutMode === 'month') { renderDonutMonths(p, el); return; }
    if (state.donutMode === 'trend') { renderDonutTrend(p, el); return; }
    if (!data.length) {
      el.innerHTML = '<div class="spend-empty"><svg class="empty-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h16l-1.5 12h-13z"/><path d="M9 8V5a3 3 0 0 1 6 0v3"/></svg>这一年还没有支出记录</div>';
      return;
    }
    var total = data.reduce(function (sum, d) { return sum + d.value; }, 0);
    /* v1.0.67：月均预算 = 近 6 个有支出月份的均值，给每行算「占预算 %」 */
    var budSum = 0, budN = 0, nowD = new Date();
    for (var bk = 1; bk <= 6; bk++) {
      var bm = new Date(nowD.getFullYear(), nowD.getMonth() - bk, 1);
      var bkStr = bm.getFullYear() + '-' + ('0' + (bm.getMonth() + 1)).slice(-2);
      var bs = 0;
      scopeRecords().forEach(function (r) {
        if (r.type !== 'income' && String(r.date || '').slice(0, 7) === bkStr) bs += r.amount;
      });
      if (bs > 0) { budSum += bs; budN++; }
    }
    var monthBudget = budN ? budSum / budN : 0;
    var yearFactor = state.donutYear === 'all' ? Math.max(1, dataYears(false).length) : 1;
    var budgetBase = monthBudget * 12 * yearFactor;
    /* 近 12 个月各分类的月度合计：给每行画一根迷你折线（第 8 条） */
    var sparkSlots = [], sparkIndex = {};
    for (var si = 11; si >= 0; si--) {
      var sd = new Date(nowD.getFullYear(), nowD.getMonth() - si, 1);
      sparkIndex[sd.getFullYear() + '-' + pad2(sd.getMonth() + 1)] = sparkSlots.length;
      sparkSlots.push(0);
    }
    var sparkByCat = {};
    scopeRecords().forEach(function (r) {
      if (r.type === 'income') return;
      var idx = sparkIndex[String(r.date || '').slice(0, 7)];
      if (idx === undefined) return;
      var cn = r.category || '其它';
      if (!sparkByCat[cn]) sparkByCat[cn] = sparkSlots.slice();
      sparkByCat[cn][idx] += r.amount;
    });
    var colors = catColors(p);
    var nameIndex = {};
    EXPENSE_CATS.forEach(function (c, i) { nameIndex[c] = i; });
    el.innerHTML = data.map(function (d, i) {
      var pct = total ? d.value / total * 100 : 0;
      var col = colors[nameIndex[d.name]] || p.primary;
      var trackW = pct;
      var spark = sparkByCat[d.name] ? catSparkSVG(sparkByCat[d.name], col) : '';
      var budChip = '';
      if (budgetBase > 0) {
        budChip = '<span class="spend-bud" title="占近6月月均折算预算">' +
          pctText(d.value / budgetBase * 100) + ' 预算</span>';
      }
      return '<button type="button" class="spend-row" data-cat="' + esc(d.name) + '"' +
        ' title="' + esc(d.name + ' ' + fmtYuan(d.value) + ' · ' + pctText(pct) + '，点击看明细') + '">' +
        '<span class="spend-rank" style="--dot:' + col + '">' + (i + 1) + '</span>' +
        '<span class="spend-name">' + esc(d.name) + '</span>' +
        '<span class="spend-track"><i style="width:' + trackW.toFixed(1) + '%;background:' + col + '"></i></span>' +
        spark +
        '<span class="spend-amt">' + fmtYuan(d.value) + '</span>' +
        '<span class="spend-pct">' + pctText(pct) + '</span>' +
        budChip + '</button>';
    }).join('');
    Array.prototype.forEach.call(el.querySelectorAll('.spend-row'), function (row) {
      row.onclick = function () { jumpToDetail({ reset: true, category: row.getAttribute('data-cat') }); };
    });
  }

  /* 结余变化：月度净额柱 + 累计结余曲线（双轴），一图看流速与存量 */
  function renderBalance(p) {
    /* v1.18.0 隐私：趋势范围是「支出」时这张「结余变化」整卡隐藏 */
    if (state.trendScope === 'expense') return;
    var rows = monthlyAgg(scopeRecords());
    var cum = cumulative(rows);
    var labels = rows.map(function (r) { return r.label; });
    var o = baseOption(p);
    o.color = [p.primary, p.income];
    o.grid = { left: 6, right: 52, top: 42, bottom: 6, containLabel: true };
    o.legend = {
      top: 2, right: 2, itemWidth: 10, itemHeight: 10, itemGap: 16, icon: 'roundRect',
      textStyle: { color: p.text2, fontSize: 11.5, fontFamily: p.font },
      data: [
        { name: '月度净额', itemStyle: { color: p.income } },
        { name: '累计结余', itemStyle: { color: p.primary } }
      ]
    };
    o.tooltip = tooltipCommon(p, {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: withAlpha(p.muted, .09) } },
      valueFormatter: function (v) { return fmtYuan(v); }
    });
    o.xAxis = catAxis(p, labels, { axisLabel: { color: p.muted, fontSize: 10.5, fontFamily: p.font, interval: labelInterval('chartBalance', labels.length, 62) } });
    o.yAxis = [
      valAxis(p),
      valAxis(p, { splitLine: { show: false }, axisLabel: { show: false }, axisLine: { show: false } })
    ];
    o.series = [
      {
        name: '月度净额', type: 'bar', barMaxWidth: 16, yAxisIndex: 0,
        data: rows.map(function (r) {
          var pos = r.balance >= 0;
          return {
            value: r.balance,
            itemStyle: {
              color: pos ? gradV(withAlpha(p.income, .9), withAlpha(p.income, .18)) : gradV(withAlpha(p.expense, .9), withAlpha(p.expense, .18)),
              borderRadius: pos ? [4, 4, 0, 0] : [0, 0, 4, 4]
            }
          };
        }),
        emphasis: { itemStyle: { shadowBlur: 10, shadowColor: withAlpha(p.primary, .28) } }
      },
      {
        name: '累计结余', type: 'line', smooth: .38, symbol: 'circle', symbolSize: 5,
        showSymbol: rows.length <= 14, yAxisIndex: 1, z: 5,
        data: cum,
        lineStyle: { width: 2.8, color: p.primary, shadowBlur: 14, shadowColor: withAlpha(p.primary, .38), shadowOffsetY: 6 },
        itemStyle: { color: p.primary, borderColor: p.surface, borderWidth: 2 },
        areaStyle: { color: gradV(withAlpha(p.primary, .22), withAlpha(p.primary, 0)) },
        markLine: {
          silent: true, symbol: 'none',
          lineStyle: { color: p.borderStrong, type: 'dashed', width: 1 },
          label: { show: false }, data: [{ yAxis: 0 }]
        },
        endLabel: {
          show: true, distance: 6,
          formatter: function (d) { return fmtBig(d.value); },
          color: p.primary, fontSize: 10.5, fontWeight: 700, fontFamily: p.font
        }
      }
    ];
    setOpt('chartBalance', o);
    lastBalanceRows = rows;
    bindAxisClick('chartBalance', function (idx) { jumpMonthFromRow(lastBalanceRows[idx]); });
  }

  /* ---------------- 图表：分析 ---------------- */
  /* 消费日历 = 日历热力图（calendar 坐标系 + heatmap 系列）。
     优化点：按分位数定色阶（大额不冲淡整图）、空白日给淡底让格网成形、
     四档渐变、提示气泡带笔数、点击直达当日。 */
  /* 年历格子的底色是「分类色 × 透明度」拼出来的 rgba，写在内联 style 上，
     CSS 变量换肤管不到 —— 深色主题下这些格子会留着浅色底（空白日最扎眼，
     一整片白块浮在深色卡片上）。配色算法抽出来，首次渲染和换肤重绘共用。 */
  /* v1.9.7：字色看「格子实际混出来的底色」，不再只看透明度。
     旧逻辑 alpha > .42 就上白字，对深色分类成立；娱乐换成亮青 #29f5e7 后
     实底白字对比度只有 1.37:1，日期数字几乎看不见。这里按 WCAG 相对亮度
     在白字 / 同色系深墨之间挑对比度更高的那个，深浅主题、双色格都适用。 */
  function relLuminance(c) {
    var r = parseColor(c) || [0, 0, 0];
    var a = r.map(function (v) { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); });
    return .2126 * a[0] + .7152 * a[1] + .0722 * a[2];
  }
  function contrastOn(a, b) {
    var x = relLuminance(a), y = relLuminance(b);
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
  }
  function yearInkOn(bg1, bg2) {
    var bgs = bg2 ? [bg1, bg2] : [bg1];
    var options = ['#ffffff', mixColor(bg1, '#12242b', .82)];
    var best = options[0], bestScore = -1;
    options.forEach(function (ink) {
      var score = 0;
      bgs.forEach(function (bg) { score += Math.min(6, contrastOn(bg, ink)); });
      if (score > bestScore) { bestScore = score; best = ink; }
    });
    return best;
  }
  function yearCellPaint(p, catHue, e, inc, ae, ai) {
    var bgE = mixColor(p.surface, catHue, ae);
    var bgI = mixColor(p.surface, p.income, ai);
    if (e && inc) {
      return { bg: 'linear-gradient(155deg,' + withAlpha(catHue, ae) + ' 0 47%,' +
        withAlpha(p.income, ai) + ' 53% 100%)', ink: yearInkOn(bgE, bgI) };
    }
    if (e) return { bg: withAlpha(catHue, ae), ink: yearInkOn(bgE) };
    if (inc) return { bg: withAlpha(p.income, ai), ink: yearInkOn(bgI) };
    return { bg: mixColor(p.surface3, p.surface, .45), ink: p.muted };
  }
  /* 换肤后就地重刷年历格子的内联色：DOM 不重建，滚动位置和点选状态都不丢 */
  function repaintYearBoard() {
    var box = $('calYearBoard');
    if (!box || box.hidden) return;
    var p = palette();
    var catKey = state.filters.category || 'all';
    var catHue = catKey === 'all' ? p.expense : (catKey === '收入' ? p.income : catColor(p, catKey));
    var cells = box.querySelectorAll('.ym-day');
    for (var i = 0; i < cells.length; i++) {
      var c = cells[i];
      var pc = yearCellPaint(p, catHue,
        Number(c.dataset.e) || 0, Number(c.dataset.i) || 0,
        Number(c.dataset.ae) || 0, Number(c.dataset.ai) || 0);
      c.style.background = pc.bg;
      c.style.color = pc.ink;
    }
    var heavies = box.querySelectorAll('.ym.is-heavy');
    for (var j = 0; j < heavies.length; j++) {
      var ink = heavies[j].dataset.heavyKind === 'income' ? p.income : catHue;
      heavies[j].style.setProperty('--heavy-ink', ink);
    }
  }

  /* v1.24.0：消费日历的年份条以前只在 bindEvents 里按静态 YEARS 建一次，
     新记的 2027 永远补不进来。现在每次渲染现算年份（dataYears 含今年与本地新增），
     列表没变就只同步选中态，变了才重建按钮。 */
  function fillCalendarYears() {
    var box = $('calendarYear'); if (!box) return;
    var years = dataYears();
    if (state.calendarYear !== 'all' && years.indexOf(Number(state.calendarYear)) < 0) {
      state.calendarYear = years[years.length - 1] || new Date().getFullYear();
    }
    var sig = years.join(',');
    if (box.dataset.sig !== sig || !box.querySelector('button[data-cy]')) {
      box.dataset.sig = sig;
      box.innerHTML = '<span class="seg-ind" aria-hidden="true"></span>' +
        years.map(function (yy) {
          return '<button type="button" data-cy="' + yy + '"' +
            (Number(state.calendarYear) === yy ? ' class="is-active"' : '') + '>' + yy + '</button>';
        }).join('');
    }
    setSegActive(box, 'data-cy', state.calendarYear);
  }
  function renderCalendar(p) {
    fillCalendarYears();
    var y = Number(state.calendarYear) || new Date().getFullYear();
    var data = calendarData(y);
    var vals = data.map(function (d) { return d[1]; }).sort(function (a, b) { return a - b; });
    /* 线性色阶在这份数据上会失效：日均几十、峰值上千，绝大多数格子挤在最低档。
       改成按分位排名着色——颜色的深浅表达"在这年里有多贵"，绝对值交给气泡。 */
    function rankPct(v) {
      if (!vals.length) return 100;
      var lo = 0, hi = vals.length - 1;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (vals[mid] < v) lo = mid + 1; else hi = mid;
      }
      return vals.length > 1 ? Math.max(8, lo / (vals.length - 1) * 100) : 100;
    }
    var ranked = data.map(function (d) { return [d[0], rankPct(d[1]), d[1], d[2]]; });
    var total = data.reduce(function (s, d) { return s + d[1]; }, 0);
    var peak = data.reduce(function (m, d) { return d[1] > m[1] ? d : m; }, ['—', 0]);

    var o = baseOption(p);
    o.tooltip = tooltipCommon(p, {
      trigger: 'item',
      confine: false,
      position: function (pt, params, dom, rect, size) {
        var w = size.contentSize[0], h = size.contentSize[1];
        return [Math.min(Math.max(pt[0] - w / 2, 6), Math.max(6, size.viewSize[0] - w - 6)),
                Math.max(6, pt[1] - h - 16)];
      },
      formatter: function (d) {
        if (!d.data) return '';
        var cnt = d.data[3] || 0;
        return '<b>' + d.data[0] + '</b><br/>支出 <b>' + fmtYuan(d.data[2]) + '</b>' + (cnt ? ' · ' + cnt + ' 笔' : '');
      }
    });
    o.visualMap = {
      /* dimension: 1 = 取 [日期, 排名] 里的排名维度。
         不写的话 ECharts 默认取末维（笔数），整张图会被笔数染色 */
      dimension: 1,
      min: 0, max: 100, calculable: false, orient: 'horizontal',
      /* 滑杆回到上一版：条宽 12、长 390、文字 10px。
         26 / 420 / 13px 那一版太抢眼，把日历格挤得没地方呼吸 */
      left: 'center', bottom: 0, itemWidth: 12, itemHeight: 390,
      text: ['贵', '省'], textGap: 10,
      textStyle: { color: p.muted, fontSize: 10, fontFamily: p.font },
      handleStyle: { shadowBlur: 10, shadowColor: 'rgba(24,39,75,.2)' },
      inRange: {
        color: [
          mixColor(p.surface3, p.surface, .3),
          mixColor(p.expense, p.surface, .74),
          mixColor(p.expense, p.surface, .44),
          p.expense
        ]
      }
    };
    o.calendar = {
      /* 底部让出 34px 给滑杆（细条款 + 10px 文字） */
      top: 38, left: 46, right: 24, bottom: 34, cellSize: ['auto', 13], range: String(y),
      itemStyle: { color: mixColor(p.surface, p.border, .55), borderColor: p.surface, borderWidth: 1.5, borderRadius: 3 },
      yearLabel: { show: false },
      monthLabel: { color: p.text2, fontSize: 10.5, fontWeight: 600, fontFamily: p.font, nameMap: 'cn', margin: 8 },
      dayLabel: { color: p.muted, fontSize: 9.5, fontFamily: p.font, firstDay: 1, nameMap: ['日', '一', '二', '三', '四', '五', '六'] },
      splitLine: { show: false }
    };
    o.series = [{
      type: 'heatmap', coordinateSystem: 'calendar', data: ranked,
      itemStyle: { borderColor: p.surface, borderWidth: 1.5, borderRadius: 3 },
      emphasis: { itemStyle: { borderColor: p.text, borderWidth: 1.5, shadowBlur: 12, shadowColor: withAlpha(p.expense, .45) } }
    }];
    setOpt('chartCalendar', o);
    bindClick('chartCalendar', function (params) {
      if (params.data && params.data[0]) jumpToDay(params.data[0]);
    });
    var sub = $('calendarSub');
    if (sub) {
      sub.textContent = y + ' 年 · 合计 ' + fmtBig(total) + ' · 最高单日 ' + fmtBig(peak[1]) +
        (peak[0] !== '—' ? '（' + peak[0].slice(5).replace('-', '.') + '）' : '') + ' · 点任意一天看明细';
    }
  }

  function renderStack(p) {
    var rows = monthlyAgg(scopeRecords());
    var labels = rows.map(function (r) { return r.label; });
    var colors = catColors(p);
    var o = baseOption(p);
    o.color = colors;
    o.grid = { left: 6, right: 12, top: 38, bottom: 6, containLabel: true };
    o.legend = { top: 2, left: 0, itemWidth: 9, itemHeight: 9, itemGap: 11, icon: 'roundRect', textStyle: { color: p.text2, fontSize: 10.5, fontFamily: p.font } };
    o.tooltip = tooltipCommon(p, { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: p.border, type: 'dashed' } }, valueFormatter: function (v) { return fmtYuan(v); } });
    o.xAxis = catAxis(p, labels, { boundaryGap: false, axisLabel: { color: p.muted, fontSize: 10, fontFamily: p.font, interval: labelInterval('chartStack', labels.length, 62) } });
    o.yAxis = valAxis(p);
    /* 深色底下半透明面积会糊成橄榄色，提高不透明度保住色相 */
    var areaAlpha = document.documentElement.getAttribute('data-theme') === 'dark' ? .82 : .58;
    o.series = EXPENSE_CATS.map(function (c, i) {
      var fill = catFill(p, colors[i]);
      return {
        name: c, type: 'line', stack: 'total', smooth: .3, symbol: 'none',
        lineStyle: { width: 1.4, color: fill },
        areaStyle: { color: withAlpha(fill, areaAlpha) },
        emphasis: { focus: 'series' },
        data: rows.map(function (r) { return round(r.byCat[c] || 0); })
      };
    });
    setOpt('chartStack', o);
    lastStackRows = rows;
    bindAxisClick('chartStack', function (idx) {
      var row = lastStackRows[idx];
      if (row) jumpToDetail({ reset: true, year: row.year, month: row.month });
    });
  }

  /* ================= v1.0.38 · 图表统一规格 =================
     七张图以前各写各的：这张折线、那张饼、另一张方块图，网格边距、字号、圆角
     一人一套，摆在同一页里像七个人画的。现在归成两种语法，差别只剩数据：
       rankBar —— 排名类：名字在左，横条长度读大小，右边挂数值
       yearBar —— 年份类：年份在横轴，竖条高度读大小，柱顶挂数值
     两套共用同一批字号（10.5 / 11）、同一套圆角（5 / 7）、同一个入场节奏
     （640ms cubicOut）、同一张 tooltip 卡片。换数据不换脸。 */
  function rankBar(p, rows, opt) {
    opt = opt || {};
    var accent = opt.accent || p.primary;
    var accent2 = opt.accent2 || p.primary2;
    var fmt = opt.fmt || function (v) { return v; };
    var maxV = Math.max.apply(null, rows.map(function (r) { return Number(r.value) || 0; }).concat([1]));
    var total = rows.reduce(function (s, r) { return s + (Number(r.value) || 0); }, 0) || 1;
    return {
      backgroundColor: 'transparent',
      animation: chartAnimOn(),
      animationDuration: chartAnimDur(),
      animationDurationUpdate: chartAnimUpdate(),
      animationEasing: 'cubicOut',
      textStyle: { fontFamily: p.font },
      grid: { left: 2, right: opt.right || 66, top: 6, bottom: 6, containLabel: true },
      tooltip: tooltipCommon(p, {
        trigger: 'item',
        formatter: function (a) {
          return '<span style="color:' + p.muted + ';font-size:11px">' + esc(a.name) + '</span>' +
            '<div style="margin-top:3px"><b style="font-size:13px">' + fmt(a.value) + '</b>' +
            '<span style="margin-left:8px;color:' + p.muted + ';font-size:11px">' + (a.value / total * 100).toFixed(1) + '%</span></div>';
        }
      }),
      xAxis: { type: 'value', max: maxV, show: false },
      yAxis: {
        type: 'category', inverse: true,
        data: rows.map(function (r) { return r.name; }),
        axisTick: { show: false }, axisLine: { show: false },
        axisLabel: {
          color: p.text2, fontSize: opt.labelSize || 11, fontWeight: 600, fontFamily: p.font,
          width: opt.labelWidth || 92, overflow: 'truncate', margin: 10,
          rich: opt.labelRich || undefined
        }
      },
      series: [{
        type: 'bar', barWidth: opt.barWidth || 10,
        showBackground: true,
        backgroundStyle: { color: p.surface3, borderRadius: 5 },
        itemStyle: {
          borderRadius: 5,
          color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
            { offset: 0, color: withAlpha(accent2, .42) },
            { offset: .6, color: accent },
            { offset: 1, color: accent }
          ])
        },
        label: {
          show: true, position: 'right', distance: 7,
          color: p.text2, fontSize: 10.5, fontWeight: 800, fontFamily: p.font,
          formatter: function (a) { return fmt(a.value); }
        },
        emphasis: { itemStyle: { shadowBlur: 14, shadowColor: withAlpha(accent, .32) } },
        data: rows.map(function (r) { return { name: r.name, value: r.value }; })
      }]
    };
  }

  function yearBar(p, rows, opt) {
    opt = opt || {};
    var accent = opt.accent || p.primary;
    var fmt = opt.fmt || function (v) { return v; };
    var axisFmt = opt.axisFmt || fmtAxis;
    var dense = rows.length > 9;
    return {
      backgroundColor: 'transparent',
      animation: chartAnimOn(),
      animationDuration: chartAnimDur(),
      animationDurationUpdate: chartAnimUpdate(),
      animationEasing: 'cubicOut',
      textStyle: { fontFamily: p.font },
      grid: { left: 2, right: 10, top: 28, bottom: 2, containLabel: true },
      tooltip: tooltipCommon(p, {
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: withAlpha(accent, .07) } },
        formatter: function (a) {
          var v = a[0]; if (!v) return '';
          return '<span style="color:' + p.muted + ';font-size:11px">' + v.axisValue + '</span>' +
            '<div style="margin-top:3px"><b style="font-size:13px">' + fmt(v.value) + '</b></div>';
        }
      }),
      xAxis: {
        type: 'category', data: rows.map(function (r) { return r.name; }), boundaryGap: true,
        axisTick: { show: false }, axisLine: { show: false },
        axisLabel: {
          color: p.muted, fontSize: 10.5, fontWeight: 600, fontFamily: p.font,
          margin: 9, hideOverlap: true, rotate: dense ? 38 : 0
        }
      },
      yAxis: {
        type: 'value', splitNumber: 3,
        axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: p.muted, fontSize: 10, fontFamily: p.font, formatter: axisFmt },
        splitLine: { lineStyle: { color: withAlpha(p.text, .08), type: 'dashed' } }
      },
      series: [{
        type: 'bar', barMaxWidth: opt.barWidth || 24, barMinHeight: 3,
        itemStyle: {
          borderRadius: [7, 7, 2, 2],
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: accent },
            { offset: 1, color: withAlpha(accent, .28) }
          ])
        },
        label: {
          show: true, position: 'top', distance: 6,
          color: p.text2, fontSize: 10.5, fontWeight: 800, fontFamily: p.font,
          formatter: function (a) { return fmt(a.value); }
        },
        emphasis: { itemStyle: { shadowBlur: 14, shadowColor: withAlpha(accent, .3) } },
        data: rows.map(function (r) { return r.value; })
      }]
    };
  }
  /* v1.0.39 · 折线语法
     同样的坐标轴、同样的字号与 tooltip 卡，只把「柱子」换成「线 + 面积」。
     年度购买趋势本来就该看走势（今年比去年多花多少），柱子只回答「哪年高」，
     线还能回答「涨得多急」。点、线、面积三件套，点可以点着跳年。 */
  function yearLine(p, rows, opt) {
    opt = opt || {};
    var accent = opt.accent || p.primary;
    var fmt = opt.fmt || function (v) { return v; };
    var axisFmt = opt.axisFmt || fmtAxis;
    var dense = rows.length > 9;
    var vals = rows.map(function (r) { return Number(r.value) || 0; });
    var maxV = Math.max.apply(null, vals.concat([1]));
    return {
      backgroundColor: 'transparent',
      animation: chartAnimOn(),
      animationDuration: chartAnimDur(),
      animationDurationUpdate: chartAnimUpdate(),
      animationEasing: 'cubicOut',
      textStyle: { fontFamily: p.font },
      grid: { left: 2, right: 16, top: 30, bottom: 2, containLabel: true },
      tooltip: tooltipCommon(p, {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: withAlpha(accent, .42), width: 1, type: 'dashed' } },
        formatter: function (a) {
          var v = a[0]; if (!v) return '';
          return '<span style="color:' + p.muted + ';font-size:11px">' + v.axisValue + '</span>' +
            '<div style="margin-top:3px"><b style="font-size:13px">' + fmt(v.value) + '</b>' +
            '<span style="margin-left:8px;color:' + p.muted + ';font-size:11px">占峰值 ' +
            (v.value / maxV * 100).toFixed(0) + '%</span></div>';
        }
      }),
      xAxis: {
        type: 'category', data: rows.map(function (r) { return r.name; }), boundaryGap: false,
        axisTick: { show: false }, axisLine: { show: false },
        axisLabel: {
          color: p.muted, fontSize: 10.5, fontWeight: 600, fontFamily: p.font,
          margin: 10, hideOverlap: true, rotate: dense ? 38 : 0
        }
      },
      yAxis: {
        type: 'value', splitNumber: 3,
        axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: p.muted, fontSize: 10, fontFamily: p.font, formatter: axisFmt },
        splitLine: { lineStyle: { color: withAlpha(p.text, .08), type: 'dashed' } }
      },
      series: [{
        type: 'line', smooth: .38, symbol: 'circle', symbolSize: 7.5,
        showSymbol: true, connectNulls: true,
        lineStyle: { width: 2.6, color: accent, shadowBlur: 10, shadowColor: withAlpha(accent, .26) },
        itemStyle: { color: accent, borderColor: p.surface, borderWidth: 2 },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: withAlpha(accent, .26) },
            { offset: 1, color: withAlpha(accent, 0) }
          ])
        },
        label: {
          show: !dense, position: 'top', distance: 7,
          color: p.text2, fontSize: 10.5, fontWeight: 800, fontFamily: p.font,
          formatter: function (a) { return fmt(a.value); }
        },
        emphasis: { scale: 1.5, itemStyle: { shadowBlur: 12, shadowColor: withAlpha(accent, .4) } },
        data: vals
      }]
    };
  }
  /* 魔方一组蓝、比赛一组青绿：两族数据在页面上本来就分色，图里继续分 */
  function cubeAccent(p) { return p.primary; }
  function compAccent(p) { return p.expense; }

  function renderTop(p) {
    var data = topItems(scopeRecords(), 10);
    /* #2 几何标识：给每行标签前面加一枚分类色小圆点。
       ECharts 的 axisLabel 用 rich 段拼出来，比在画布外再叠 DOM 稳。 */
    var colorMap = catColors(p);
    var catIdx = {}; EXPENSE_CATS.forEach(function (c, i) { catIdx[c] = i; });
    var rich = {};
    var rows = data.map(function (d) {
      var col = colorMap[catIdx[d.category]] || p.primary;
      var key = 'c' + Math.abs(col.replace(/[^a-zA-Z0-9]/g, '')).toString(36);
      rich[key] = { fontSize: 13, color: col, fontWeight: 700 };
      var mark = '{' + key + '|●} ' + esc(d.name);
      return { name: mark, value: d.value };
    });
    setOpt('chartTop', rankBar(p, rows, {
      fmt: function (v) { return fmtYuan(v); },
      labelWidth: 98, right: 82, barWidth: 11,
      labelRich: rich
    }));
    bindClick('chartTop', function (params) {
      if (params.name) jumpToDetail({ reset: true, q: params.name, label: '已搜索：' + params.name });
    });
  }

  /* 总览里的魔方板块：只读 cubeLedger_v1，跟账本 store 一丁点都不交叉。
     四张数字卡各自独立成块，两张图也各有自己的卡 —— 不再挤在一个大容器里。 */
  function cubeData() {
    if (LOCKED) {
      var s = window.QZ_CACHE && window.QZ_CACHE.cube;
      return (s && Array.isArray(s.cubes) && Array.isArray(s.competitions)) ? s : null;
    }
    try {
      var raw = localStorage.getItem('cubeLedger_v1');
      var d = raw ? JSON.parse(raw) : null;
      return (d && Array.isArray(d.cubes) && Array.isArray(d.competitions)) ? d : null;
    } catch (e) { return null; }
  }
  function cubeMoney(n) {
    return '¥' + (Number(n) || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  /* 柱尾标签用的短金额：¥983 / ¥1.2k，省掉两位小数，
     卡片被拉窄时标签才不会顶出图框 */
  function cubeMoneyShort(n) {
    var v = Number(n) || 0;
    if (Math.abs(v) >= 1000) return '¥' + (Math.round(v / 100) / 10) + 'k';
    return '¥' + Math.round(v);
  }
  /* 容器尺寸变了要重算画布：ECharts 只在 init 那一刻量一次容器，
     卡片改宽窄（拖布局、换分栏）之后它还按老尺寸画，
     轴标签和柱尾数字就跑到框外面去了。这里盯住容器，变一次 resize 一次。 */
  var _chartRO = null;
  function watchChartRO() {
    if (typeof ResizeObserver === 'undefined' || !hasEcharts) return;
    if (!_chartRO) {
      _chartRO = new ResizeObserver(function (entries) {
        entries.forEach(function (en) {
          var inst = echarts.getInstanceByDom(en.target);
          if (inst) inst.resize();
        });
      });
    }
    ['cubeYearChart', 'cubeTypeChart', 'cmChart_model', 'cmChart_brand', 'cmChart_cubeprice', 'cmChart_compyear', 'cmChart_compprov', 'cmChart_compprice'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { try { _chartRO.observe(el); } catch (e) {} }
    });
  }
  function cubePaint(el, option) {
    if (!el || !hasEcharts) return null;
    var chart = echarts.getInstanceByDom(el) || echarts.init(el);
    /* 必须登记进统一注册表：resizeAll 只认 charts 里的实例，
       之前魔方这两张图没登记，卡片改宽窄后画布一直是旧尺寸，
       图和标签就顶着框边跑出去了。 */
    if (el.id) charts[el.id] = chart;
    chart.setOption(option, true);
    return chart;
  }
  /* 从总览跳进魔方页并带上筛选：iframe 第一次进这一页才挂载，
     消息可能比子页脚本早到，所以用重试把条件送到位。 */
  function jumpCube(filter) {
    setView('cube', filter && filter.tab);
    if (!filter) return;
    var tries = 0;
    (function send() {
      var f = $('cubeFrame'), ready = false, w = null;
      try {
        w = f && f.contentWindow;
        /* src 一挂上去就不是空的，但那时 iframe 还是 about:blank —— 消息会丢。
           等子页真的 ready 再发，工作台入口才不会停在默认标签。 */
        ready = !!(w && w.document && w.document.readyState === 'complete' &&
          /cube\.html/.test(w.location.href));
      } catch (e) { ready = false; }
      if (ready) {
        try { w.postMessage({ __ledgerCubeFilter: filter }, '*'); } catch (e) { /* noop */ }
        return;
      }
      if (tries++ < 80) setTimeout(send, 120);
    })();
  }


  /* v1.0.27：魔方子页原来的六张统计卡搬进账本总览。
     数据只读 cubeLedger_v1，和账本 store 不交叉；ECharts 没加载时照样画，
     所以放在 hasEcharts 判断之前。 */
  /* v1.0.32：六张统计卡从进度条换成真图表。
     数据仍只读 cubeLedger_v1；点图元沿用原来的 jumpCube 筛选路径。 */
  function renderCubeMiniLists(d) {
    var cubes = (d && d.cubes) || [], comps = (d && d.competitions) || [];
    var tally = function (list, pick) {
      var m = {};
      list.forEach(function (x) { var k = String(pick(x) || '').trim(); if (k) m[k] = (m[k] || 0) + 1; });
      return Object.keys(m).map(function (k) { return { k: k, n: m[k] }; })
        .sort(function (a, b) { return b.n - a.n || a.k.localeCompare(b.k, 'zh-CN'); }).slice(0, 8);
    };
    var byYear = function (list, countOnly) {
      var m = {};
      list.forEach(function (x) {
        var y = String(x.date || '').slice(0, 4);
        if (!/^\d{4}$/.test(y)) return;
        var o = m[y] || (m[y] = { n: 0, sum: 0 });
        o.n++; if (!countOnly) o.sum += Number(x.price) || 0;
      });
      return Object.keys(m).map(function (k) { return { k: k, n: m[k].n, sum: m[k].sum }; })
        .sort(function (a, b) { return a.k.localeCompare(b.k); });
    };
    /* 六张卡各算一组 {name, value}，再选一种语法：
       排名类（型号 / 厂家 / 省份）走 rankBar，年份类（购买、年度价格、
       比赛年份、比赛年度价格）走 yearBar。语法统一，参数不同。 */
    var rankRows = function (list, pick) {
      return tally(list, pick).map(function (r) { return { name: r.k, value: r.n }; });
    };
    var yearRows = function (list, countOnly) {
      return byYear(list, countOnly).map(function (r) { return { name: r.k, value: countOnly ? r.n : r.sum }; });
    };
    var yuanAxis = function (v) { return v >= 1000 ? '¥' + (v / 1000) + 'k' : '¥' + v; };
    var cnt = function (u) { return function (v) { return v + ' ' + u; }; };
    var specs = [
      { kind: 'brand', gram: 'rank', rows: rankRows(cubes, function (x) { return x.brand || '未分类'; }), fmt: cnt('条'), tab: 'cubes', key: 'brand' },
      { kind: 'cubeprice', gram: 'line', rows: yearRows(cubes, false), fmt: cubeMoneyShort, axisFmt: yuanAxis, tab: 'cubes', key: 'year' },
      { kind: 'compyear', gram: 'year', rows: yearRows(comps, true), fmt: cnt('场'), axisFmt: function (v) { return v; }, tab: 'competitions', key: 'year' },
      { kind: 'compprov', gram: 'rank', rows: rankRows(comps, function (x) { return x.province || '未填写'; }), fmt: cnt('场'), tab: 'competitions', key: 'province' },
      { kind: 'compprice', gram: 'line', rows: yearRows(comps, false), fmt: cubeMoneyShort, axisFmt: yuanAxis, tab: 'competitions', key: 'year' }
    ];
    var fallback = function (sp) {
      var host = document.querySelector('[data-cube-list="' + sp.kind + '"]'); if (!host) return;
      var max = Math.max.apply(null, [1].concat(sp.rows.map(function (r) { return r.value; })));
      host.innerHTML = sp.rows.length ? sp.rows.map(function (r) {
        return '<button type="button" class="cm-row" data-cube-jump="' + sp.tab + '" data-cube-key="' + sp.key + '" data-v="' + esc(r.name) + '">' +
          '<span class="cm-name">' + esc(r.name) + '</span><span class="cm-track"><i style="width:' + (r.value / max * 100).toFixed(1) + '%"></i></span>' +
          '<b class="cm-val">' + esc(sp.fmt(r.value)) + '</b></button>';
      }).join('') : '<div class="cm-empty">暂无数据</div>';
    };
    if (!hasEcharts) { specs.forEach(fallback); return; }
    var p = palette();
    specs.forEach(function (sp) {
      var host = document.querySelector('[data-cube-list="' + sp.kind + '"]'); if (!host) return;
      host.id = 'cmChart_' + sp.kind;
      host.className = 'cm-list cm-chart ' + (sp.gram === 'rank' ? 'is-rank' : 'is-year');
      if (!sp.rows.length) { host.innerHTML = '<div class="cm-empty">暂无数据</div>'; return; }
      var isComp = sp.tab === 'competitions';
      var accent = isComp ? compAccent(p) : cubeAccent(p);
      var opt = sp.gram === 'rank'
        ? rankBar(p, sp.rows, {
            accent: accent, accent2: isComp ? '#3fd0b0' : p.primary2,
            fmt: sp.fmt, labelWidth: 74, labelSize: 10.5, right: 54, barWidth: 9
          })
        : sp.gram === 'line'
          ? yearLine(p, sp.rows, { accent: accent, fmt: sp.fmt, axisFmt: sp.axisFmt })
          : yearBar(p, sp.rows, { accent: accent, fmt: sp.fmt, axisFmt: sp.axisFmt, barWidth: 20 });
      var chart = cubePaint(host, opt);
      if (!chart) return;
      chart.off('click');
      chart.on('click', function (params) {
        var name = params && params.name; if (!name) return;
        var val = String(name);
        if (sp.kind === 'compprov' && (val === '未填写' || val === '未识别省份')) val = '__unknown__';
        var filter = { tab: sp.tab }; filter[sp.key] = val; jumpCube(filter);
      });
    });
  }
  function renderCubeOverview() {
    var d = cubeData();
    var cubes = d ? d.cubes : [], comps = d ? d.competitions : [];
    var spend = 0, compSpend = 0;
    cubes.forEach(function (x) { spend += Number(x.price) || 0; });
    comps.forEach(function (x) { compSpend += Number(x.price) || 0; });
    var set = function (id, v) { var el = $(id); if (el) el.textContent = v; };
    set('cubeCnt', String(cubes.length));
    set('cubeSpend', cubeMoney(spend));
    set('cubeComp', String(comps.length));
    set('cubeFee', cubeMoney(compSpend));

    /* 四条小比例条：两两成对，读的是「这一项在同类里的占比」——
       收藏 vs 参赛比数量，魔方支出 vs 报名费比金额。
       不做没分母的假进度条，条子背后永远有一个说得清的分母。 */
    var bar = function (id, v) {
      var el = $(id);
      if (el) el.style.width = Math.max(2, Math.min(100, isFinite(v) ? v : 0)).toFixed(1) + '%';
    };
    var cntAll = cubes.length + comps.length;
    var cashAll = spend + compSpend;
    /* v1.0.40：四块统计砖只留数字，比例条拿掉 */
    /* 四格并在一条里：每一格都是一扇门，点进去就是筛好的魔方页 */
    var cells = document.querySelectorAll('[data-cube-filter]');
    for (var ci = 0; ci < cells.length; ci++) {
      (function (cell) {
        var kind = cell.dataset.cubeFilter;
        var go = function () {
          if (kind === 'comp' || kind === 'fee') jumpCube({ tab: 'competitions' });
          else jumpCube({ tab: 'cubes' });
        };
        cell.onclick = go;
        cell.onkeydown = function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); }
        };
      })(cells[ci]);
    }

    renderCubeMiniLists(d);
    if (!hasEcharts) return;
    var p = palette();

    /* 年度购买支出：v1.0.39 改成折线。
       柱状只能比高低，走势要靠脑补；折线把斜率直接给出来，
       哪一年开始加码、哪一年收手，一眼就看得见。 */
    var years = {};
    cubes.forEach(function (x) {
      var y = String(x.date || '').slice(0, 4);
      if (/^\d{4}$/.test(y)) years[y] = (years[y] || 0) + (Number(x.price) || 0);
    });
    var yk = Object.keys(years).sort();
    var yearChart = cubePaint($('cubeYearChart'), yk.length
      ? yearLine(p, yk.map(function (y) {
          return { name: y, value: round(years[y]) };
        }), {
          accent: cubeAccent(p),
          fmt: cubeMoneyShort,
          axisFmt: function (v) { return v >= 1000 ? '¥' + (v / 1000) + 'k' : '¥' + v; }
        })
      : yearBar(p, [], {}));
    if (yearChart) {
      yearChart.off('click');
      yearChart.on('click', function (a) { jumpCube({ tab: 'cubes', year: String(a.name) }); });
    }

    /* 类型支出排行：跟「高频项目 TOP 10」同一种横向柱 —— 长名字截断、
       条长读比例、右侧挂金额，一张页面上所有排名图长得一模一样。 */
    var types = {};
    cubes.forEach(function (x) {
      var t = String(x.type || '').trim() || '未分类';
      types[t] = (types[t] || 0) + (Number(x.price) || 0);
    });
    var rows = Object.keys(types).map(function (k) { return { name: k, value: round(types[k]) }; })
      .sort(function (a, b) { return b.value - a.value; }).slice(0, 8);
    var typeChart = cubePaint($('cubeTypeChart'), rankBar(p, rows, {
      accent: cubeAccent(p), accent2: p.primary2,
      fmt: cubeMoneyShort, labelWidth: 96, right: 68, barWidth: 11
    }));
    if (typeChart) {
      typeChart.off('click');
      typeChart.on('click', function (a) { jumpCube({ tab: 'cubes', type: String(a.name) }); });
    }

    watchChartRO();
  }

  /* 数字入场：每次进入总览都重播。
     直接对元素逐个重启动画（清 animation → 强制 reflow → 恢复），
     比切 body class 可靠：不受上一次 class 残留、也不依赖嵌套 rAF 的时序。
     KPI 大数字慢（2s），错落但收得住；洞察区小字走 replayInsights()。 */
  function renderCharts(view, mode) {
    if (view === 'overview') {
      try { renderCubeOverview(); } catch (e) { warnChart(renderCubeOverview, e); }
      try { renderPriciest(); } catch (e) { warnChart(renderPriciest, e); }
      try { renderAnnual(); } catch (e) { warnChart(renderAnnual, e); }
    }
    if (!hasEcharts) return;
    var prevMode = RENDER_MODE;
    if (mode) RENDER_MODE = mode;
    var p = palette();
    if (view === 'overview') {
      /* 合并页：预算条三图 + 消费日历 / 分类走势 / 高频项目。
         逐张隔离：某一张画失败（例如 echarts 少打包了某个组件）不该
         把后面几张一起带走 —— v1.0.70 裁 echarts 时漏了 calendar 组件，
         renderCalendar 一抛错，renderStack / renderTop 整片跟着消失。 */
      var jobs = [renderTrend, renderDonut, renderBalance, renderWeight, renderCalendar, renderStack, renderTop];
      for (var i = 0; i < jobs.length; i++) {
        try { jobs[i](p); } catch (e) { warnChart(jobs[i], e); }
      }
    }
    RENDER_MODE = prevMode;
  }
  function warnChart(fn, e) {
    if (window.console && console.warn) {
      console.warn('[chart]', (fn && fn.name) || 'unknown', e && e.message ? e.message : e);
    }
  }

  /* ---------------- 数字动效：一条时间轴 ---------------- */
  /* 数字、比例条、折线必须共用一条 rAF 和同一条缓动，否则永远「不同步」。
     之前三轨道各写各的，有两个稳定的误差源：
     ① 缓动不同：比例条/折线走 CSS transition 的 cubic-bezier(.16,1,.3,1)，
        它在前半段比 quint ease-out 快很多（进度 25% 时条已到 82%、数字才 76%，
        进度 10% 时是 49% vs 41%），看起来就是「条长完了、数字还在滚」；
     ② 起算点不同：CSS transition-delay 从样式生效那一帧起算，rAF 从回调
        时间戳起算，两边天然差一两帧，错峰延迟（90/180/270ms）又会各自漂移。
     所以这里只留一条轴：谁要动就 add 一个任务，同一帧里拿到同一个 e。 */
  function axis() {
    var list = [], start = 0, raf = 0;
    function tick(now) {
      if (!start) start = now;
      var pending = 0;
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (it.done) continue;
        var left = now - start - it.delay;
        if (left < 0) { pending++; continue; }
        var t = left / it.dur;
        if (t >= 1) { it.apply(1); it.done = true; }
        else { it.apply(1 - Math.pow(1 - t, 5)); pending++; }
      }
      raf = pending ? requestAnimationFrame(tick) : 0;
    }
    return {
      add: function (delay, apply, dur) {
        list.push({ delay: delay || 0, apply: apply, dur: dur || 2000 });
        if (!raf) raf = requestAnimationFrame(tick);
      }
    };
  }
  /* 数字从 0 滚到 target，进度 e 与同一轴上比例条/折线完全一致 */
  function rollNumber(ax, el, target, formatter, delay, dur) {
    if (!el) return;
    el.dataset.value = String(target);
    el.textContent = formatter(0);          /* 立刻归零，别让旧值多挂 270ms */
    ax.add(delay, function (e) {
      el.textContent = e >= 1 ? formatter(target) : formatter(target * e);
    }, dur);
  }
  /* 洞察区读数与进度条一起动。
     之前只滚 .ins-key（卡片标题右侧的小数），卡里面真正显眼的
     「过往对比 / 本月剩余 / 年度结余」数字用的是 .ir-line b，
     进度条是 .ir-bar i —— 两类都没被选中，所以截图里它们全是静止的。
     现在两者同轴：横条不按下标排队，而是跟「它正上方那个数字」用同一个
     delay，卡内一行数字配一行条才是一组，跨卡错峰也不会错位。 */
  function animateInsights(root) {
    if (!root) return;
    var ax = axis();
    /* ---- 1) 数字滚动 ---- */
    var groups = [
      { sel: '.ir-line b', dur: 2000, step: 140 },   /* 卡内大数，主力 */
      { sel: '.ins-mtd > b', dur: 2000, step: 0 },
      { sel: '.ins-key', dur: 900, step: 60 }          /* 标题旁小字，快一点 */
    ];
    var bigs = [];   /* 卡内大数节点 + 它的 delay，给同卡横条对时间用 */
    groups.forEach(function (g) {
      var els = root.querySelectorAll(g.sel);
      Array.prototype.forEach.call(els, function (el, i) {
        if (el.querySelector('i')) return;   /* 带单位后缀（kg）的跳过，避免拆坏结构 */
        var text = String(el.textContent || '').trim();
        var m = /^([^0-9\-]*)(-?[\d,]+(?:\.\d+)?)([^0-9]*)$/.exec(text);
        if (!m) return;
        var target = Number(m[2].replace(/,/g, ''));
        if (!isFinite(target)) return;
        var pre = m[1], suf = m[3], dec = (m[2].split('.')[1] || '').length;
        var delay = i * g.step;
        if (g.sel === '.ir-line b') bigs.push({ el: el, delay: delay });
        el.textContent = pre + (dec ? '0.' + new Array(dec + 1).join('0') : '0') + suf;
        ax.add(delay, function (e) {
          if (e >= 1) { el.textContent = text; return; }
          el.textContent = pre + fmtGrouped(target * e, dec) + suf;
        }, g.dur);
      });
    });
    /* ---- 2) 横条：与正上方 .ir-line 里的数字同 delay 同缓动 ---- */
    var bars = root.querySelectorAll('.ir-bar i, .ins-prog i, .tb-track i');
    Array.prototype.forEach.call(bars, function (bar, i) {
      var raw = bar.style.width || '';
      if (!raw || raw === '0%' || raw === '0') return;
      var targetPct = parseFloat(raw);
      if (!isFinite(targetPct)) return;
      var delay = i * 90;                      /* 没有配对数字时的兜底节奏 */
      var ln = bar.parentElement && bar.parentElement.previousElementSibling;
      if (ln && ln.classList && ln.classList.contains('ir-line')) {
        var b = ln.querySelector('b');
        for (var k = 0; k < bigs.length; k++) {
          if (bigs[k].el === b) { delay = bigs[k].delay; break; }
        }
      }
      bar.style.transition = 'none';
      bar.style.width = '0%';
      ax.add(delay, function (e) {
        bar.style.width = (targetPct * e).toFixed(2) + '%';
      }, 2000);
    });
  }
  function sparkline(svg, values, color, w, h, opt) {
    if (!svg) return;
    if (!values.length) { svg.innerHTML = ''; return; }
    w = w || 120; h = h || 34;
    var pad = 2;
    /* v1.12.12：旧版把 0 硬塞进取值域，收入从 10 万掉到 0 时 spark 会变成
       一整块实心面积，四格里三格是细线、一格是色块，看着像两种组件。
       现在贴合数据本身（上下各留 12% 余量），四格都是同一种「形状」。 */
    var lo = Math.min.apply(null, values), hi = Math.max.apply(null, values);
    if (hi === lo) hi = lo + 1;
    var padV = (hi - lo) * .12;
    var min = lo - padV, max = hi + padV;
    var range = (max - min) || 1;
    var pts = values.map(function (v, i) {
      return [pad + (i / Math.max(1, values.length - 1)) * (w - 2 * pad), h - pad - ((v - min) / range) * (h - 2 * pad)];
    });
    var d = pts.map(function (pt, i) { return (i ? 'L' : 'M') + pt[0].toFixed(1) + ',' + pt[1].toFixed(1); }).join(' ');
    var area = d + ' L' + (w - pad) + ',' + h + ' L' + pad + ',' + h + ' Z';
    svg.innerHTML = '<path class="area" d="' + area + '" fill="' + color + '"/><path class="line" d="' + d + '" stroke="' + color + '"/>';
    /* 折线与数字同步增长：用 clip-path 从左向右揭示整张 SVG。
       之前用 stroke-dasharray + getTotalLength() 做描边，但 SVG 是
       preserveAspectRatio="none" + vector-effect:non-scaling-stroke，
       路径在 viewBox 里的长度和实际渲染像素长度不一致，dash 用完后
       后面一段画不出来 —— 就是截图里那种「折线分成几截」的现象。
       clip-path 直接裁整个图形，跟路径长度无关，不会再分段。
       这里也走统一时间轴：CSS transition 与数字的 rAF 缓动不同，
       拆开写会看到「线跑在前面、数字慢慢追」。 */
    if (opt && opt.ax) {
      svg.style.transition = 'none';
      svg.style.clipPath = 'inset(0 100% 0 0)';
      opt.ax.add(opt.delay || 0, function (e) {
        svg.style.clipPath = e >= 1 ? 'inset(0 0% 0 0)'
          : 'inset(0 ' + ((1 - e) * 100).toFixed(2) + '% 0 0)';
      }, opt.dur || 2000);
    } else if (opt && opt.animate) {
      var dur = opt.dur || 2000, delay = opt.delay || 0;
      svg.style.transition = 'none';
      svg.style.clipPath = 'inset(0 100% 0 0)';
      void svg.getBoundingClientRect();
      svg.style.transition = 'clip-path ' + dur + 'ms cubic-bezier(.16,1,.3,1) ' + delay + 'ms';
      svg.style.clipPath = 'inset(0 0% 0 0)';
    }
  }

  /* ---------------- 概览条 ---------------- */
  function totalsOf(list) {
    var i = 0, e = 0, ni = 0, ne = 0;
    list.forEach(function (r) {
      if (r.type === 'income') { i += r.amount; ni++; } else { e += r.amount; ne++; }
    });
    return { income: round(i), expense: round(e), balance: round(i - e), nIncome: ni, nExpense: ne };
  }
  /* 上一年同期总账：只有"单年"视图才有对照，混合视图返回 null。
     2024 没有 2023 的数据，自然落到"无同期"。
     带出月份数——上半年/下半年才有的年份要按月均比，不能拿总数跟整年比 */
  function prevYearTotals() {
    if (state.year === 'all') return null;
    var y = String(Number(state.year) - 1);
    var list = allRecords().filter(function (r) {
      return String(r.date).slice(0, 4) === y && inStatsScope(r);
    });
    if (!list.length) return null;
    var t = totalsOf(list);
    var mm = {};
    list.forEach(function (r) { mm[r.month] = true; });
    t.months = Object.keys(mm).length;
    return t;
  }
  /* 同比百分比。两边月份数不齐（比如 2024 只有下半年）就换成月均比，
     否则"2025 全年 vs 2024 半年"会算出 +160% 这种假增速 */
  function yoyPct(cur, curMonths, prev, prevMonths) {
    if (prev === null || prev === undefined || !isFinite(prev)) return null;
    var uneven = curMonths && prevMonths && (curMonths < 12 || prevMonths < 12);
    var c = uneven ? cur / Math.max(1, curMonths) : cur;
    var p = uneven ? prev / Math.max(1, prevMonths) : prev;
    if (!p) return null;
    return (c - p) / Math.abs(p) * 100;
  }
  function setDelta(el, pct, unit) {
    if (!el) return;
    if (pct === null || pct === undefined || !isFinite(pct)) {
      el.classList.remove('up');
      el.classList.remove('down');
      el.textContent = state.year === 'all' ? '多年合看' : '无同期';
      el.hidden = false;
      el.title = '当前视图没有可比的同期数据';
      return;
    }
    el.hidden = false;
    el.textContent = (pct > 0 ? '▲ ' : pct < 0 ? '▼ ' : '＝ ') + Math.abs(pct).toFixed(1) + (unit || '%');
    el.title = '同比' + (pct > 0 ? '上升' : pct < 0 ? '下降' : '持平') + Math.abs(pct).toFixed(1) + '%';
  }
  /* v1.18.0 隐私：统计页「月度收支趋势」范围切到支出时，全页只留支出。
     总收入 / 净结余 / 储蓄率三格、结余变化图、社保与个税卡都直接隐藏，
     不留 0、不留空壳 —— 截图分享支出时看不到任何收入信息。 */
  function syncOverviewPrivacy() {
    var exp = state.trendScope === 'expense';
    var strip = document.querySelector('.stat-strip');
    if (strip) strip.classList.toggle('is-exp-only', exp);
    var cells = document.querySelectorAll('.stat-strip .stat-cell');
    for (var i = 0; i < cells.length; i++) {
      var j = cells[i].getAttribute('data-jump');
      cells[i].hidden = exp && j !== 'expense';
    }
    var bal = $('chartBalance');
    var balCard = bal && bal.closest ? bal.closest('.chart-card') : null;
    if (balCard) balCard.hidden = exp;
    var sal = document.querySelector('.pay-card');
    if (sal) sal.hidden = exp;
  }
  function renderKpis() {
    syncOverviewPrivacy();
    var records = scopeRecords();
    var rows = monthlyAgg(records);
    var t = totalsOf(records);
    var income = t.income, expense = t.expense, balance = t.balance;
    var months = rows.length || 1;
    var rate = income > 0 ? (balance / income * 100) : 0;
    var p = palette();
    var prev = prevYearTotals();
    var dates = records.map(function (r) { return r.date; }).sort();
    var spanD = dates.length
      ? Math.max(1, Math.round((new Date(dates[dates.length - 1] + 'T00:00:00') - new Date(dates[0] + 'T00:00:00')) / 864e5) + 1)
      : 1;

    /* 四个数字 + 比例条 + 三条折线，全部挂在同一条时间轴上：
       同样的 2s、同样的 quint 缓动、同样的 90ms 错峰步长。
       缓动曲线选择说明见 axis() 上方的注释。 */
    var ax = axis();
    rollNumber(ax, $('kpiIncome'), income, fmtBig, 0);
    rollNumber(ax, $('kpiExpense'), expense, fmtBig, 90);
    rollNumber(ax, $('kpiBalance'), balance, fmtBig, 180);
    rollNumber(ax, $('kpiRate'), rate, function (v) { return v.toFixed(1) + '%'; }, 270);

    var balEl = $('kpiBalance');
    if (balEl) { balEl.classList.toggle('pos', balance > 0); balEl.classList.toggle('neg', balance < 0); }

    /* 每格第二行：能算同比就给同比，混合视图就退回月均 / 日均 / 笔数 */
    var pm = prev && prev.months;
    setDelta($('deltaIncome'), prev ? yoyPct(income, months, prev.income, pm) : null);
    setDelta($('deltaExpense'), prev ? yoyPct(expense, months, prev.expense, pm) : null);
    setDelta($('deltaBalance'), prev ? yoyPct(balance, months, prev.balance, pm) : null);
    var prevRate = prev && prev.income > 0 ? (prev.balance / prev.income * 100) : null;
    setDelta($('deltaRate'), prev && prevRate !== null ? rate - prevRate : null, ' pt');

    /* 每格两条脚注：左边口径，右边规模 / 占比 —— 填满原来空着的右半边 */
    setText('kpiIncomeSub', '月均 ' + fmtBig(income / months));
    setText('kpiIncomeSub2', t.nIncome + ' 笔');
    setText('kpiExpenseSub', '日均 ' + fmtBig(expense / spanD));
    setText('kpiExpenseSub2', t.nExpense + ' 笔');
    setText('kpiBalanceSub', '月均 ' + fmtBig(balance / months));
    setText('kpiBalanceSub2', '占收入 ' + (income > 0 ? (balance / income * 100).toFixed(0) : 0) + '%');
    setText('kpiRateSub', balance >= 0 ? '结余 ' + fmtBig(balance) : '超支 ' + fmtBig(-balance));
    setText('kpiRateSub2', prevRate === null ? '近 ' + months + ' 个月' : '去年 ' + prevRate.toFixed(1) + '%');

    /* 比例条与储蓄率数字同一任务槽（270ms），逐帧同 e：条长到几成就代表
       数字滚到几成，不会再出现「条已经满了、百分数还在爬」 */
    var fill = $('rateFill');
    if (fill) {
      var pct = Math.max(0, Math.min(100, rate));
      fill.style.transition = 'none';
      fill.style.width = '0%';
      ax.add(270, function (e) {
        fill.style.width = e >= 1 ? pct.toFixed(1) + '%' : (pct * e).toFixed(2) + '%';
      });
    }

    sparkline($('sparkIncome'), rows.map(function (r) { return r.income; }), p.income, 100, 26, { ax: ax, delay: 0 });
    sparkline($('sparkExpense'), rows.map(function (r) { return r.expense; }), p.expense, 100, 26, { ax: ax, delay: 90 });
    sparkline($('sparkBalance'), rows.map(function (r) { return r.balance; }), p.primary, 100, 26, { ax: ax, delay: 180 });
  }

  function setText(id, v) {
    var el = $(id);
    if (el) el.textContent = v;
  }

  /* ---------------- 日历：分类 / 子类筛选（与工具条同一行） ---------------- */
  var cmpYear = 2026, cmpMonth = 11, cmpOpen = false;
  /* 分类 / 子类各是一条独立的等宽分段控件，和「全部 / 支 / 收」完全同款：
     段数写进 --seg-n，滑块靠 --seg-i 平移。
     关键：按钮与 .seg-ind 只在「集合真的变了」时重建；同一次筛选切换
     只改 is-active 与 --seg-i，滑块节点留在原地，transform 过渡才会跑。 */
  /* 滑块拖过一次会留下内联 transform；如果不清掉，之后点按钮只改 --seg-i
     也推不动滑块 —— 这就是"选项选中了但滑块不动"的根因。
     任何一次非拖拽的状态变化都先清内联，让 CSS 的 --seg-i 重新接管。
     拖动中的滑块带 data-busy，不会被这里打断。 */
  function resetSegInd(el) {
    var ind = el && el.querySelector('.seg-ind');
    if (!ind || ind.dataset.busy === '1') return;
    ind.style.transition = '';
    ind.style.transform = '';
  }
  function syncFilterSeg(el) {
    if (!el) return;
    var bs = el.querySelectorAll('button[data-cat], button[data-sub], button[data-quick]');
    var idx = 0, ac = '';
    for (var i = 0; i < bs.length; i++) {
      if (bs[i].classList.contains('is-active')) {
        idx = i;
        ac = bs[i].style.getPropertyValue('--c') || '';
      }
    }
    el.style.setProperty('--seg-n', String(bs.length || 1));
    el.style.setProperty('--seg-i', String(idx));
    el.dataset.active = String(idx);
    if (ac) el.style.setProperty('--ac', ac);
    resetSegInd(el);
  }
  function markActive(el, attr, value) {
    if (!el) return;
    Array.prototype.forEach.call(el.querySelectorAll('button[' + attr + ']'), function (b) {
      b.classList.toggle('is-active', b.getAttribute(attr) === String(value));
    });
  }
  function renderCatBar(p) {
    var catBox = $('catRow'), subBox = $('subRow'), wrap = $('ctFilters');
    if (!catBox || !subBox) return;
    var cat = state.filters.category;
    var colors = catColors(p);
    var theme = document.documentElement.getAttribute('data-theme') || 'light';
    var expOnly = state.filters.type === 'expense';

    /* 主类：换肤或换配色才重建。筛选切换时节点保持不动，滑块真正滑过去。
       配色自定义后按钮的 --c/--ink 必须跟着变，所以颜色本身也进签名。 */
    var colSig = colors.join(',') + '|' + p.income;
    var mainSig = theme + '|' + p.primary + '|' + p.income + '|' + EXPENSE_CATS.join(',') + '|' + colSig + '|' + state.filters.type;
    if (catBox.dataset.sig !== mainSig) {
      var html = '<span class="seg-ind" aria-hidden="true"></span>' +
        '<button type="button" data-cat="all" style="--c:' + p.primary + ';--ink:' + catInk(p, p.primary) + '">全部</button>';
      EXPENSE_CATS.forEach(function (c, i) {
        html += '<button type="button" data-cat="' + esc(c) + '" style="--c:' + colors[i] + ';--ink:' + catInk(p, colors[i]) + '">' + esc(c) + '</button>';
      });
      /* v1.18.0 隐私：筛选到「支」时不摆「收入」分类按钮 */
      if (!expOnly) html += '<button type="button" data-cat="收入" style="--c:' + p.income + ';--ink:' + catInk(p, p.income) + '">收入</button>';
      catBox.innerHTML = html;
      catBox.dataset.sig = mainSig;
    }
    markActive(catBox, 'data-cat', cat);
    syncFilterSeg(catBox);

    /* 子类：换分类 / 换肤 / 笔数变化才重建；同一分类里换子类只挪滑块 */
    var names = [], counts = {}, tot = 0;
    /* 笔数按「收支 / 金额 / 星期 / 搜索」这一层算，跟右侧金额 chip 同一口径 */
    var core = rangeRecords().filter(matchCore);
    if (cat !== 'all') {
      core.forEach(function (r) {
        if (r.category !== cat) return;
        counts[r.sub] = (counts[r.sub] || 0) + 1;
        tot++;
      });
      names = subCatNames(cat);
    }

    /* 右侧金额统计：和上方所有筛选一起联动 —— 分类 / 子类 / 收支 / 金额档 /
       星期 / 搜索全叠上之后，取当前粒度区间（年 / 月 / 周 / 日）的合计。
       收支分开算：支出绿、收入红，跟账本的配色口径一致。 */
    var expSum = 0, incSum = 0;
    rangeRecords().filter(matchFilters).forEach(function (r) {
      if (r.type === 'income') incSum += r.amount;
      else expSum += r.amount;
    });
    var sumBox = $('subSum');
    if (sumBox) {
      sumBox.hidden = false;
      var label = ({ year: '年统计', month: '月统计', week: '周统计', day: '日统计' })[state.scale] || '统计';
      var expOn = expSum > 0 || !incSum;
      var incOn = incSum > 0;
      /* 数字整组包一层：子类条收窄后统计框会被拉长，标签贴左、数字贴右，
         中间那段留白才不会把三个数扯成三列（v1.9.1） */
      var body = '<span class="ss-lab">' + label + '</span><span class="ss-vals">';
      if (expOn) {
        body += '<b class="ss-num is-exp"><i>支</i>' + fmtBig(expSum) + '</b>';
      }
      if (incOn) {
        body += '<b class="ss-num is-inc"><i>收</i>' + fmtBig(incSum) + '</b>';
      }
      /* v1.9.1：统计数旁边再给一个平均值 —— 年看月均、月 / 周看日均，日不摊
         （一天的平均没有意义）。选了具体分类时，摊的就是这个分类。 */
      var avgN = (state.scale === 'day') ? 0 : periodSpan();
      var avgTxt = '';
      if (avgN > 0) {
        var avgLab = state.scale === 'year' ? '月均' : '日均';
        var avgUnit = state.scale === 'year' ? ' 个月' : ' 天';
        var avgVal = (expOn ? expSum : incSum) / avgN;
        avgTxt = fmtBig(avgVal);
        body += '<b class="ss-avg" title="' + (expOn ? '支出' : '收入') + avgLab +
          '（合计摊到 ' + avgN + avgUnit + '）"><i>' + avgLab + '</i>' + avgTxt + '</b>';
      }
      body += '</span>';
      sumBox.innerHTML = body;
      sumBox.setAttribute('aria-label', label + '：支出 ' + fmtBig(expSum) +
        (incOn ? '，收入 ' + fmtBig(incSum) : '') +
        (avgTxt ? '，' + (expOn ? '支出' : '收入') + (state.scale === 'year' ? '月均 ' : '日均 ') + avgTxt : ''));
    }
    /* 「全部」时子类那一行本来是空的：这段空白改成最近 5 笔，
       随手就能看见刚刚记下的账；选了具体分类就让位给子类按钮。 */
    var strip = $('recentStrip'), rlist = $('recentList');
    if (strip && rlist) {
      strip.onclick = function (e) {
        var b = e.target && e.target.closest ? e.target.closest('.rs-item') : null;
        if (b && b.dataset.day) jumpToDay(b.dataset.day);
      };
      var showRecent = (cat === 'all');
      strip.hidden = !showRecent;
      if (showRecent) {
        /* v1.18.0 隐私：筛选到「支」时「最近」只挑支出，收入一笔都不露 */
        var pool = expOnly
          ? allRecords().filter(function (r) { return r.type !== 'income'; })
          : allRecords();
        var recs = sortedDesc(pool).slice(0, 8);
        /* v1.0.103：最近记录也接上异常高消费预警，和日历格子同一套口径
           （同分类近 6 月单笔均值 ×2.5、样本 <3 不判）。整段只算一次 amap。 */
        var amap = anomalyMap(pool);
        var rsig = recs.map(function (r) {
          return [r.id, r.date, r.amount, r.category, r.sub, r.note, r.type,
            catColor(p, r.category), anomalyLevel(r, amap)].join('|');
        }).join('~');
        if (rlist.dataset.sig !== rsig) {
          rlist.dataset.sig = rsig;
          rlist.innerHTML = recs.length ? recs.map(function (r, ri) {
            var inc = r.type === 'income';
            var newDay = ri > 0 && recs[ri - 1].date !== r.date;
            var note = String(r.note || r.sub || r.category || '').trim();
            var lv = anomalyLevel(r, amap);
            var bad = lv > 0;
            /* 133×36 两行装：上行备注，下行「日期 · 金额」。备注因此不用被
               金额和日期挤成一团省略号，五颗并排也是齐的。 */
            var c = catColor(p, r.category);
            /* 分隔线是独立装饰元素，不是按钮的伪元素 —— 点在线上不会跳到后一天 */
            return (newDay ? '<i class="rs-sep" aria-hidden="true"></i>' : '') +
              '<button type="button" class="rs-item' + warnClass(lv) + '" data-day="' + esc(r.date) + '" style="--c:' + c + ';--ink:' + catInk(p, c) + '" aria-label="' +
              esc(r.date + ' ' + note + ' ' + (inc ? '收入 ' : '支出 ') + fmtYuan(r.amount) + (bad ? '，' + warnText(lv) : '')) + '" title="' +
              esc(r.date + ' · ' + (r.category || '') + (r.sub ? ' / ' + r.sub : '') + (r.note ? ' · ' + r.note : '') + (bad ? ' · ' + warnText(lv) : '')) + '">' +
              '<i class="rs-dot"></i>' +
              '<span class="rs-body">' +
              '<span class="rs-note">' + esc(note) + '</span>' +
              '<span class="rs-meta">' +
              '<b class="rs-day">' + esc(String(r.date || '').slice(5)) + '</b>' +
              '<em class="rs-amt ' + (inc ? 'is-inc' : 'is-exp') + '">' + (inc ? '+' : '-') +
              esc(fmtYuan(r.amount).slice(1)) + '</em>' +
              '</span></span></button>';
          }).join('') : '<span class="rs-none">还没有记录</span>';
        }
        /* v1.8.5：「全部」把最近记录摊开成一块浮层。
           一条横向滚动的条最多露 5~6 笔，想找前几天的记录只能去日历里翻。 */
        var rmore = $('rsMore');
        if (rmore) {
          var totRecs = pool.length;
          rmore.hidden = !showRecent || !totRecs;
          rmore.innerHTML = '全部 <b>' + totRecs + '</b>';
          rmore.setAttribute('aria-label', '查看全部 ' + totRecs + ' 条记录');
        }
      }
    }
    var subSig = names.length ? theme + '|' + p.primary + '|' + colSig + '|' + cat + '|' + names.join(',') + '|' +
      names.map(function (n) { return counts[n] || 0; }).join(',') + '|' + tot + '|' +
      state.filters.sub + '|' + state.scale + '|' + state.filters.type :
      'all|' + state.scale + '|' + state.filters.type;
    var sumSig = state.scale + '|' + state.filters.type + '|' + cat + '|' + state.filters.sub + '|' +
      state.filters.weekday + '|' + (state.filters.amount || 'all') + '|' + state.filters.q + '|' +
      Math.round(expSum * 100) + '|' + Math.round(incSum * 100) + '|' + theme;
    if (sumBox && sumBox.dataset.sig !== sumSig) {
      sumBox.dataset.sig = sumSig;
      sumBox.classList.add('is-swap');
      setTimeout(function () { sumBox.classList.remove('is-swap'); }, 220);
    }
    if (subBox.dataset.sig !== subSig) {
      var sub = '';
      if (names.length) {
        var base = catColor(p, cat);
        sub = '<span class="seg-ind" aria-hidden="true"></span>';
        sub += '<button type="button" class="ct-sub" data-sub="all" style="--c:' + p.primary + ';--ink:' + catInk(p, p.primary) + '"><span class="ct-sub-t">全部</span><b>' + tot + '</b></button>';
        names.forEach(function (name, i) {
          var n = counts[name] || 0;
          var step = names.length <= 1 ? .1 : (i / Math.max(1, names.length - 1)) * .5;
          var col = mixColor(base, p.surface, .1 + step * .45);
          sub += '<button type="button" class="ct-sub' + (n ? '' : ' is-empty') + '" data-sub="' + esc(name) +
            '" style="--c:' + col + ';--ink:' + catInk(p, col) + '">' + '<span class="ct-sub-t">' + esc(name) + '</span><b>' + n + '</b></button>';
        });
      }
      subBox.innerHTML = sub;
      subBox.dataset.sig = subSig;
    }
    if (names.length) {
      markActive(subBox, 'data-sub', state.filters.sub);
      syncFilterSeg(subBox);
    }
    /* 子类行只在选了具体分类之后才有内容；「全部」时整行空着，
       但行高留着 —— 工具条不跟着筛选变高变矮，棋盘不上下抖 */
    subBox.hidden = !names.length;
    if (wrap) wrap.classList.add('has-sub');
  }
  function syncCalLegend() { renderCatBar(palette()); }

  /* 日期标题弹层：年→年历、月→月历、周→周历、天→日历。
     四种粒度共用同一个浮层，内容按 state.scale 现场生成。 */
  function renderCmp() {
    var pop = $('calMonthPop'), box = $('cmpMonths'), title = $('cmpTitle');
    if (!box) return;
    var scale = state.scale, i;
    if (pop) pop.setAttribute('data-mode', scale);
    if (scale === 'year') {
      if (title) title.textContent = cmpYear + '年 · 选择年份';
      if (pop) pop.setAttribute('aria-label', '选择年份');
      var years = [];
      for (i = cmpYear - 5; i <= cmpYear + 6; i++) years.push(i);
      box.innerHTML = '<div class="dp-months dp-years">' + years.map(function (y) {
        return '<button type="button" class="dp-month' + (y === state.calMonth.year ? ' is-active' : '') +
          '" data-year="' + y + '">' + y + '</button>';
      }).join('') + '</div>';
      return;
    }
    if (scale === 'month') {
      if (title) title.textContent = cmpYear + '年';
      if (pop) pop.setAttribute('aria-label', '选择月份');
      box.innerHTML = '<div class="dp-months">' + MONTH_CN.map(function (n, ix) {
        var active = cmpYear === state.calMonth.year && (ix + 1) === state.calMonth.month;
        return '<button type="button" class="dp-month' + (active ? ' is-active' : '') +
          '" data-month="' + (ix + 1) + '">' + n + '</button>';
      }).join('') + '</div>';
      return;
    }
    if (title) title.textContent = cmpYear + '年 ' + cmpMonth + '月';
    if (scale === 'week') {
      if (pop) pop.setAttribute('aria-label', '选择周');
      var first = new Date(cmpYear, cmpMonth - 1, 1);
      var last = new Date(cmpYear, cmpMonth, 0);
      var cur = startOfWeek(first), n = 1, html = '';
      var anchorWeek = dateKey(startOfWeek(anchorDate()));
      while (cur <= last) {
        var e = new Date(cur); e.setDate(e.getDate() + 6);
        var k = dateKey(cur);
        var label = (cur.getMonth() + 1) + '/' + cur.getDate() + ' — ' + (e.getMonth() + 1) + '/' + e.getDate();
        html += '<button type="button" class="dp-week-btn' + (k === anchorWeek ? ' is-active' : '') +
          '" data-week-start="' + k + '"><b>第 ' + n + ' 周</b><span>' + label + '</span></button>';
        cur = new Date(cur); cur.setDate(cur.getDate() + 7); n++;
      }
      box.innerHTML = '<div class="dp-weeks">' + html + '</div>';
      return;
    }
    /* day：与日历同款周一开头的迷你月历 */
    if (pop) pop.setAttribute('aria-label', '选择日期');
    var f = new Date(cmpYear, cmpMonth - 1, 1);
    var offset = (f.getDay() + 6) % 7;
    var dim = new Date(cmpYear, cmpMonth, 0).getDate();
    var count = Math.ceil((offset + dim) / 7) * 7;
    var today = todayStr(), sel = dateKey(anchorDate()), days = '';
    for (i = 0; i < count; i++) {
      var d = new Date(cmpYear, cmpMonth - 1, 1 - offset + i);
      var key = dateKey(d), cls = 'dp-day';
      if (d.getMonth() !== cmpMonth - 1) cls += ' is-other';
      if (key === today) cls += ' is-today';
      if (key === sel) cls += ' is-selected';
      days += '<button type="button" class="' + cls + '" data-date="' + key + '" aria-label="' + key + '">' + d.getDate() + '</button>';
    }
    box.innerHTML = '<div class="dp-days"><div class="dp-week"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>' +
      '<div class="dp-grid">' + days + '</div></div>';
  }
  function shiftCmp(dir) {
    if (state.scale === 'year' || state.scale === 'month') cmpYear += dir;
    else {
      cmpMonth += dir;
      if (cmpMonth < 1) { cmpMonth = 12; cmpYear -= 1; }
      else if (cmpMonth > 12) { cmpMonth = 1; cmpYear += 1; }
    }
    renderCmp();
  }
  function openCmp() {
    var pop = $('calMonthPop'), title = $('calTitle');
    if (!pop || !title) return;
    var a = (state.scale === 'week' || state.scale === 'day')
      ? anchorDate() : new Date(state.calMonth.year, state.calMonth.month - 1, 1);
    cmpYear = state.scale === 'year' ? state.calMonth.year : a.getFullYear();
    cmpMonth = a.getMonth() + 1;
    cmpOpen = true;
    pop.hidden = false;
    title.classList.add('is-open');
    title.setAttribute('aria-expanded', 'true');
    renderCmp();
  }
  function closeCmp() {
    var pop = $('calMonthPop'), title = $('calTitle');
    cmpOpen = false;
    if (pop) pop.hidden = true;
    if (title) { title.classList.remove('is-open'); title.setAttribute('aria-expanded', 'false'); }
  }

  /* ---------------- 日历：四种粒度的棋盘 ---------------- */
  /* 列表排序口径：餐饮 → 日常 → 交通 → 服饰 → 娱乐 → 收入。
     收入永远垫底，跟上面五类之间留一道隔断；同类里金额大的在前。 */
  function catRank(r) {
    if (r.type === 'income' || r.category === '收入') return EXPENSE_CATS.length;
    var i = EXPENSE_CATS.indexOf(r.category);
    return i < 0 ? EXPENSE_CATS.length : i;
  }
  function sortByCat(a, b) {
    var d = catRank(a) - catRank(b);
    return d || (b.amount - a.amount);
  }
  function groupByDate(rows) {
    var map = {};
    rows.forEach(function (r) { (map[r.date] = map[r.date] || []).push(r); });
    Object.keys(map).forEach(function (k) { map[k].sort(sortByCat); });
    return map;
  }
  function itemHTML(p, r, opts) {
    var c = r.type === 'income' ? p.income : catColor(p, r.category);
    var ink = catInk(p, c);
    var sign = r.type === 'income' ? '+' : '−';
    var label = r.note || r.sub;
    var lv = anomalyLevel(r, anomalyMap(allRecords()));
    var bad = lv > 0;
    var tip = label + ' · ' + r.sub + ' · ' + fmtYuan(r.amount) + (bad ? ' · ' + warnText(lv) : '');
    /* v1.12.6：异常从「图标」变成「胶囊描边」，名称行把位置全部还给文字；
       读屏仍要听得见轻重，所以异常条目补一条 aria-label。 */
    var aria = bad ? ' aria-label="' + esc((r.type === 'income' ? '收入 ' : '支出 ') + label +
      ' ' + fmtYuan(r.amount) + '，' + warnText(lv)) + '"' : '';
    var isNew = r.id && r.id === state.newId && Date.now() < state.newUntil;
    return '<button type="button" class="cal-item' + (r.type === 'income' ? ' is-inc' : '') +
      (isNew ? ' is-new' : '') + warnClass(lv) +
      '" data-id="' + esc(r.id) + '"' + aria +
      ' style="--c:' + c + ';--ink:' + ink + '" title="' + esc(tip) + '">' +
      '<span class="ci-name"><i></i>' +
      '<span>' + esc(label) + '</span></span>' +
      (opts && opts.noAmount ? '' : '<b>' + sign + fmtChip(r.amount) + '</b>') + '</button>';
  }
  /* ---------------- 最近记录浮层（「全部」） ----------------
     v1.8.5：横向那条只能露 5~6 笔，点「全部」在这里列出最近 60 笔。
     浮层挂在 body 上（不受筛选卡片的 overflow 限制），桌面落在按钮下方、
     手机贴着屏幕底边展开成一块可滚动的面板；点任意一行跳到那天的天页。 */
  function ensureRecentPop() {
    var pop = $('recentPop');
    if (pop) return pop;
    pop = document.createElement('div');
    pop.id = 'recentPop';
    pop.className = 'recent-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', '最近记录');
    pop.hidden = true;
    document.body.appendChild(pop);
    pop.addEventListener('click', function (e) {
      var row = e.target.closest ? e.target.closest('.rp-row') : null;
      if (row) { closeRecentPop(); jumpToDay(row.dataset.day); return; }
      if (e.target.closest && e.target.closest('#rpClose')) closeRecentPop();
    });
    return pop;
  }
  function closeRecentPop() {
    var pop = $('recentPop'); if (!pop || pop.hidden) return;
    pop.hidden = true;
    var b = $('rsMore'); if (b) b.setAttribute('aria-expanded', 'false');
  }
  function openRecentPop() {
    var pop = ensureRecentPop(), btn = $('rsMore');
    var p = palette();
    /* v1.18.0 隐私：筛选到「支」时，最近记录浮层也只列支出 */
    var pool = state.filters.type === 'expense'
      ? allRecords().filter(function (r) { return r.type !== 'income'; })
      : allRecords();
    var all = sortedDesc(pool);
    var recs = all.slice(0, 60);
    var amap = anomalyMap(pool);
    pop.innerHTML = '<div class="rp-head"><b>最近记录</b><i>共 ' + all.length + ' 笔' +
      (all.length > recs.length ? ' · 显示最近 ' + recs.length : '') + '</i>' +
      '<button type="button" class="rp-close" id="rpClose" aria-label="关闭">×</button></div>' +
      '<div class="rp-list">' + recs.map(function (r) {
        var inc = r.type === 'income';
        var lv = anomalyLevel(r, amap);
        var c = catColor(p, r.category);
        var note = String(r.note || r.sub || r.category || '').trim();
        return '<button type="button" class="rp-row' + warnClass(lv) + '" data-day="' + esc(r.date) + '" style="--c:' + c + '"' +
          ' aria-label="' + esc(r.date + ' ' + note + ' ' + (inc ? '收入 ' : '支出 ') + fmtYuan(r.amount) + (lv ? '，' + warnText(lv) : '')) + '">' +
          '<i class="rp-dot"></i>' +
          '<b class="rp-day">' + esc(String(r.date || '').slice(5)) + '</b>' +
          '<span class="rp-note">' + esc(note) + '</span>' +
          '<em class="rp-amt ' + (inc ? 'is-inc' : 'is-exp') + '">' + (inc ? '+' : '−') +
          esc(fmtYuan(r.amount).slice(1)) + '</em></button>';
      }).join('') + '</div>';
    pop.hidden = false;
    /* 定位：默认贴按钮左下；右边放不下就往左翻，手机改为贴底展开 */
    var br = btn ? btn.getBoundingClientRect() : { left: 12, bottom: 96, width: 60 };
    var pw = pop.offsetWidth, ph = pop.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = Math.min(Math.max(8, br.left), Math.max(8, vw - pw - 8));
    var top = br.bottom + 8;
    if (top + ph > vh - 8) top = Math.max(8, br.top - ph - 8);
    if (pw >= vw - 16) { left = 8; top = Math.max(8, Math.min(top, vh - ph - 8)); }
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }

  /* 右上角收支胶囊：净额 + 一颗呼吸点，代替原来的整块填色。
     v1.8.5：同日 3 笔以上，在净额前挂一颗笔数小签（"3笔"）。
     格子里的条目会被裁成「前 N 条 + N 笔」，光看条目数不准；这颗签是
     唯一能一眼说明"这天很密"的信号，且在手机那档（合计胶囊整块隐藏）另有
     左下角的 .cal-sum 兜底。 */
  function daySumHTML(p, items) {
    if (!items.length) return '<span class="cal-daysum is-off" aria-hidden="true"></span>';
    var de = 0, di = 0;
    items.forEach(function (r) { if (r.type === 'income') di += r.amount; else de += r.amount; });
    var net = de - di;                       /* 支出为正，收入为负 */
    var posNum = di - de;                    /* 净收入 */
    var def = posNum >= 0;
    var col = def ? p.income : p.expense;
    var txt = (def ? '+' : '−') + fmtChip(Math.abs(posNum));
    /* v1.18.0 隐私：筛选到「支」时一整天只有支出：胶囊提示别再写「收入 ¥0 · 净额」，
       分享支出截图不该带出收入口径的字样 */
    var expOnly = state.filters.type === 'expense';
    var tip = expOnly
      ? '支出 ' + fmtYuan(de) + ' · ' + items.length + ' 笔'
      : '支出 ' + fmtYuan(de) + ' · 收入 ' + fmtYuan(di) + ' · 净额 ' + fmtYuan(posNum) + ' · ' + items.length + ' 笔';
    var busy = items.length >= 3;
    return '<span class="cal-daysum' + (busy ? ' is-busy' : '') + '" style="--ds:' + col + ';--ds-ink:' + catInk(p, col) +
      '" role="img" aria-label="' + esc(tip) + '" title="' + esc(tip) + '">' +
      (busy ? '<i class="ds-n">' + items.length + '笔</i>' : '') + txt + '</span>';
  }

  /* 一条条目的最小/最大高度。15px 是 "色点 + 11px 字" 还看得清的底线；
     46px 是两块式再高也只是空，不如把空间留给下面的行 */
  var ENTRY_GAP = 3, ENTRY_MIN = 22, ENTRY_MAX = 48;
  /* v1.0.94：月格条目高度改成定值，不再「条少就发胖」。
     v1.0.96：容量固定成「2 列 × 2 行」四格，行高由整格高度按两行反推。
       不再按「这一格能站几行」算的原因：能站几行取决于窗口高度 —— 1000px
       高的窗口一格 84px（站得下两行 35px），900px 只剩 68px（只站得下一行），
       于是同一份数据在大窗口是「3 条全显示」、小窗口变成「2 条 + 1 笔」。
       容量现在是一条规则而不是算出来的结果：≤4 条全显示，>4 条前 3 条 +
       第 4 格「+N 笔」，窗口多高都一个样子。
     行高只跟高度有关，且两行永远取同一个值 —— 只放 1 条的格子也不发胖，
     全月胶囊因此完全同尺寸。 */
  var MONTH_SLOTS = 4;        /* 2 列 × 2 行 */
  /* 两行各 20px 是可读底线：10.5px 的字行高 12.4px，上下还各留得下 3.8px。
     这个数不是「理想行高」而是「两行模式的准入门槛」—— 1366×768 的笔记本
     一格只有 47px，门槛要是卡在 24（需要 52px）就整片降级成一行，
     三条记录只能显示一条 + 「+2 笔」，那正是要避免的。 */
  var MONTH_ROW_MIN = 20;
  var MONTH_ROW_MAX = 40;     /* 再高就是一颗胖胶囊：77px 宽的身子拉到 44px 会显臃肿，
                                 多出来的高度留成底部呼吸更好看 */
  var MONTH_GAP = 4;          /* 两行之间 4px —— 40px 的胶囊旁边 3px 的缝看着是黏住的 */
  /* 行高低于这个数走单行式（名称 …… 金额）。40 是两块式的最低身高：
     名称 15.6 + 金额 15 + 上下内边距 5 = 35.6，再多抠就挤在一起了。 */
  var ENTRY_TIGHT_AT = 40;
  function narrowGrid() {
    return !!(window.matchMedia && window.matchMedia('(max-width: 620px)').matches);
  }
  /* 条少 —— 每条高一截，最多 48px；条多 —— 均分，压到 22px 为止；
     再多的部分折成 "+N 笔"，点格子或它都进当日明细。
     extraSel 用于底部还有固定条（周视图的汇总）时，把那段高度先扣掉。

     v1.0.95：拆成 measure / commit 两段。原来一个格子里「读一次 clientHeight
     写一次 --row-h」，42 个格子就是 42 次强制重排 —— 月历每次重建要 40ms 上下，
     正好压在滑块动画的尾巴上。现在月历先量完所有格子再统一写，整条重建只剩
     一次布局。 */
  function measureStack(cell, box, headSel, perRow, minRow, maxRow, extraSel, moreOutside, shared, fixedCap) {
    var nodes = box.querySelectorAll('.cal-item');
    var count = nodes.length;
    if (!count) return { cell: cell, box: box, count: 0, moreOutside: moreOutside, host: moreOutside ? cell : box };

    var head = headSel ? cell.querySelector(headSel) : null;
    var extra = extraSel ? cell.querySelector(extraSel) : null;
    /* 格子内边距与表头下边距在一屏里是同一个值，42 个格子各调一次
       getComputedStyle 是白花的开销（profile 里它占了重建时间的三分之一）。
       调用方量一次传进来，量不到再自己读。 */
    var sh = shared || {};
    var padT = sh.padT, padB = sh.padB, headMB = sh.headMB;
    if (padT === undefined || padB === undefined) {
      var cs = window.getComputedStyle(cell);
      padT = parseFloat(cs.paddingTop) || 0;
      padB = parseFloat(cs.paddingBottom) || 0;
    }
    if (headMB === undefined) headMB = head ? (parseFloat(window.getComputedStyle(head).marginBottom) || 0) : 4;
    var headH = head ? head.offsetHeight + headMB : 30;
    var extraH = extra ? extra.offsetHeight + (parseFloat(window.getComputedStyle(extra).marginTop) || 0) : 0;
    /* 整格可用高度（不扣 ＋ 与 +N 笔） */
    var availFull = Math.max(minRow, cell.clientHeight - padT - padB - headH);
    var avail = Math.max(minRow, availFull - extraH);

    /* ---- 固定四格档（桌面月格）--------------------------------------
       行数由规则定、不由可用高度定：永远按两行算，只放 1 条的格子也用同一个
       行高 —— 一格一个高度，全月胶囊才一样大。
       available 真不够两行（矮窗口）时才退回一行：两行各 12px 的方块里连
       11px 的字都塞不下，不如老老实实一行 + 「+N 笔」。 */
    if (fixedCap) {
      var twoRows = avail >= minRow * 2 + MONTH_GAP;
      var rowsF = twoRows ? Math.max(1, Math.round(fixedCap / perRow)) : 1;
      var capF = rowsF * perRow;
      var keepF = count < capF ? count : capF;
      var restF = count - keepF;
      if (restF > 0) {
        /* 第 4 格让给「+N 笔」：前 3 条照常显示，末格挂一个 +N。
           restF 是"还有多少笔没露出来"，不是"总数"。 */
        keepF = Math.max(1, capF - 1);
        restF = count - keepF;
      }
      var rowHF = Math.floor((avail - MONTH_GAP * (rowsF - 1)) / rowsF);
      rowHF = Math.max(minRow, Math.min(maxRow, rowHF));
      /* 月格一律单行式（名称 …… 金额）。两块式（名在上、金额在下）是给
         周视图那种 130px 宽的一列一条用的；77px 宽的月格套两块式，名称贴
         左上角、金额贴右下角，中间空出一大块，看起来像两块碎片而不是一颗
         胶囊 —— 这是 v1.0.96 加高行高之后才暴露出来的。 */
      return {
        cell: cell, box: box, host: box, nodes: nodes,
        count: count, keep: keepF, rest: restF, rowH: rowHF,
        moreOutside: false, tight: true
      };
    }

    var rowsFit = Math.max(1, Math.floor((avail + ENTRY_GAP) / (minRow + ENTRY_GAP)));
    var capacity = rowsFit * perRow;
    var overflow = count > capacity;
    /* 溢出时「+N 笔」怎么摆，两档分开：
       桌面 —— 占末位那一格，和条目同尺寸。月格 35px 的胶囊下面再压一条
         30px 的横条，两行条目就装不下了（35×2+3 加 30 早超过一格高度），
         一整天只剩两条可看；占末位之后是「3 条 + 一格 +N」，方块还都一样大。
       手机 —— 一条只有 5~6px 高，6px 的行里塞不进「+N」两个字，仍旧让它在
         格子底部独占一行（.cal-cell > .cal-more 那条绝对定位规则）。 */
    var keep, rest, boxH = avail;
    if (!overflow) {
      keep = count; rest = 0;
    } else if (moreOutside) {
      /* 手机那条「+N 笔」只要 14px 高（一行 9px 字），比桌面的 28px 横条薄一半，
         所以只从可用高度里让出 16px —— 让 30px 的话 78px 的格子里只剩一条可见 */
      var pillH = minRow < 12 ? 16 : 30;
      boxH = Math.max(minRow, availFull - pillH);
      var rowsN = Math.max(1, Math.floor((boxH + ENTRY_GAP) / (minRow + ENTRY_GAP)));
      keep = Math.min(count - 1, rowsN * perRow);
      rest = count - keep;
    } else {
      keep = Math.max(1, capacity - 1);
      rest = count - keep;
    }
    var slots = keep + (overflow && !moreOutside ? 1 : 0);
    var rows = Math.max(1, Math.ceil(slots / perRow));
    var rowH = Math.floor((boxH - ENTRY_GAP * (rows - 1)) / rows);
    rowH = Math.max(minRow, Math.min(maxRow, rowH));

    return {
      cell: cell, box: box, host: moreOutside ? cell : box, nodes: nodes,
      count: count, keep: keep, rest: rest, rowH: rowH, moreOutside: moreOutside
    };
  }
  function commitStack(job) {
    var cell = job.cell, box = job.box, host = job.host;
    var more = host.querySelector('.cal-more');
    if (!job.count) {
      if (more) more.parentNode.removeChild(more);
      if (job.moreOutside) cell.classList.remove('has-more');
      return;
    }
    /* nodes 是活集合，从头往后删，每删一个后面的下标自然前移 */
    var nodes = job.nodes;
    for (var k = job.keep; k < job.count; k++) box.removeChild(nodes[k]);
    box.style.setProperty('--row-h', job.rowH + 'px');
    /* 两块式（名在上、金额在下）要 40px 才站得住。月格在 40px 以下走单行式，
       否则同一个月的格子会一半两块式一半单行式 —— 那正是「胶囊形状不一样」。
       周格一列 130px，行高常常 48px 以上，仍用两块式。 */
    box.classList.toggle('is-tight', job.tight !== undefined ? job.tight : job.rowH < ENTRY_TIGHT_AT);

    if (job.rest > 0) {
      if (!more) {
        more = document.createElement('button');
        more.type = 'button';
        more.className = 'cal-more';
        more.setAttribute('data-more', cell.getAttribute('data-date'));
        host.appendChild(more);
      }
      more.innerHTML = '<span class="cm-full">+' + job.rest + ' 笔</span><span class="cm-mini">+' + job.rest + '</span>';
      more.title = '查看 ' + cell.getAttribute('data-date') + ' 的全部 ' + job.count + ' 笔';
    } else if (more) {
      more.parentNode.removeChild(more);
    }
    if (job.moreOutside) cell.classList.toggle('has-more', job.rest > 0);
  }
  function fitStack(cell, box, headSel, perRow, minRow, maxRow, extraSel, moreOutside) {
    commitStack(measureStack(cell, box, headSel, perRow, minRow, maxRow, extraSel, moreOutside));
  }

  function fillMonthEntries(grid) {
    var narrow = narrowGrid();
    var perRow = narrow ? 1 : 2;
    var cells = grid.children;
    /* v1.0.96：右下角那颗 ＋ 取消了，整格高度都归条目，不给任何东西预留 28px。
       于是「3 条」不会再被压成「2 条 + 1 笔」，2×2 四格也才站得下。 */
    var extraSel = null;
    /* 手机窄档仍是一列 5~6px 的纯色条（一格 50px 宽放不下两颗带字的胶囊）；
       桌面按规则固定四格，行高 24~44 之间由整格高度反推。 */
    var minRow = narrow ? 5 : MONTH_ROW_MIN;
    var maxRow = narrow ? 6 : MONTH_ROW_MAX;
    var fixedCap = narrow ? 0 : MONTH_SLOTS;

    /* 先量完所有格子（只读），再统一写回去（只写）—— 一次布局，不是 42 次 */
    var jobs = [];
    /* 内边距 / 表头下边距量一次就够，42 个格子共用 */
    var shared = null;
    if (cells.length) {
      var cs0 = window.getComputedStyle(cells[0]);
      var head0 = cells[0].querySelector('.cal-cell-head');
      shared = {
        padT: parseFloat(cs0.paddingTop) || 0,
        padB: parseFloat(cs0.paddingBottom) || 0,
        headMB: head0 ? (parseFloat(window.getComputedStyle(head0).marginBottom) || 0) : 4
      };
    }
    for (var i = 0; i < cells.length; i++) {
      var box = cells[i].querySelector('.cal-items');
      if (!box) continue;
      /* narrow 那档的「+N 笔」是格子底部的横条（不是格子里的方块） */
      jobs.push(measureStack(cells[i], box, '.cal-cell-head', perRow, minRow, maxRow, extraSel, narrow, shared, fixedCap));
    }
    for (var j = 0; j < jobs.length; j++) commitStack(jobs[j]);
  }

  function renderMonthBoard(p, board) {
    var grid = $('calGrid');
    if (!grid) return;
    var y = state.calMonth.year, m = state.calMonth.month;
    var byDate = groupByDate(board);
    var first = new Date(y, m - 1, 1);
    var offset = (first.getDay() + 6) % 7;
    var daysInMonth = new Date(y, m, 0).getDate();
    var cells = Math.ceil((offset + daysInMonth) / 7) * 7;
    var today = todayStr();
    var html = '';
    for (var i = 0; i < cells; i++) {
      var d = new Date(y, m - 1, 1 - offset + i);
      var key = dateKey(d);
      var other = d.getMonth() !== m - 1;
      var items = other ? [] : (byDate[key] || []);
      /* v1.8.5：同日 3 笔以上，格子左下角压一颗「当日合计」。
         手机那档隐藏了右上角的净额胶囊，一格只剩几条纯色条，
         没有这行字就完全看不出这天花了多少。桌面不显示（右上角已有净额 + 笔数）。
         只算支出合计：一条 5px 的色条说不了收支两件事。 */
      var sumTag = '';
      if (!other && items.length >= 3) {
        var sumE = 0;
        items.forEach(function (r) { if (r.type !== 'income') sumE += r.amount; });
        if (sumE > 0) {
          sumTag = '<span class="cal-sum" aria-hidden="true">¥' + fmtAxis(sumE) + '</span>';
        }
      }
      var cls = 'cal-cell';
      if (other) cls += ' is-other';
      /* 法定节假日与周末同款粉底；调休上班的周末反过来撤掉粉底 */
      var holi = other ? '' : holiNameOf(key);
      var makeup = other ? false : isMakeupWork(key);
      if (makeup) cls += ' is-makeup';
      else if (holi) cls += ' is-holiday';
      else if (d.getDay() === 0 || d.getDay() === 6) cls += ' is-weekend';
      if (key === today) cls += ' is-today';
      if (key === state.focusDate) cls += ' is-focus';
      /* 先把全部条目都写进去，裁几条、每条多高，交给第二遍按真实高度算 */
      /* v1.0.96：不再生成右下角那颗 ＋。月格四格都被条目占满，它没地方站。
         入口没丢 —— 单击格子就是「记一笔」（和这颗 ＋ 同一个动作），
         双击进当日明细，侧栏也常年有「+ 记一笔」。
         周视图的 ＋ 仍在（见 renderWeekBoard）—— 一列一条的宽栏底部有空位。 */
      html += '<div class="' + cls + '" data-date="' + key + '" data-other="' + (other ? '1' : '0') + '">' +
        (!other && key === today ? '<i class="cal-beam" aria-hidden="true"></i>' : '') +
        '<div class="cal-cell-head"><div class="cal-dayleft"><span class="cal-daynum">' + d.getDate() + '</span>' +
        lunarTag(holi, makeup, other ? null : lunarOf(d)) +
        (d.getDate() === 1 ? '<span class="cal-monthtag">' + (d.getMonth() + 1) + '月</span>' : '') + '</div>' +
        daySumHTML(p, items) + '</div>' +
        '<div class="cal-items">' + items.map(function (r) { return itemHTML(p, r); }).join('') + '</div>' +
        sumTag +
        '</div>';
    }
    grid.innerHTML = html;
    fillMonthEntries(grid);
  }

  function renderWeekBoard(p, board) {
    var box = $('calWeekGrid');
    if (!box) return;
    var b = rangeBounds();
    var byDate = groupByDate(board);
    var today = todayStr();
    var html = '';
    for (var i = 0; i < 7; i++) {
      var d = new Date(b.from.getFullYear(), b.from.getMonth(), b.from.getDate() + i);
      var key = dateKey(d);
      var items = (byDate[key] || []).slice();
      /* 同类挨在一起：按分类固定顺序，同类里按金额从大到小 */
      items.sort(sortByCat);
      var de = 0, di = 0;
      items.forEach(function (r) { if (r.type === 'income') di += r.amount; else de += r.amount; });
      var expOnly = state.filters.type === 'expense';
      var tot = de + di, net = round(di - de);
      var cls = 'wk-col';
      if (key === today) cls += ' is-today';
      if (i >= 5) cls += ' is-weekend';
      html += '<div class="' + cls + '" data-date="' + key + '">' +
        (key === today ? '<i class="cal-beam cal-beam-strong" aria-hidden="true"></i>' : '') +
        '<div class="wk-head">' +
        '<div class="wk-head-top"><span class="wk-dow">' + WEEKDAYS[i] + '</span>' +
        '<b class="wk-day">' + d.getDate() + '</b></div>' +
        '<div class="wk-head-sum">' +
        (de ? '<span class="wk-out">−' + fmtChip(de) + '</span>' : '') +
        (di ? '<span class="wk-in">+' + fmtChip(di) + '</span>' : '') +
        (!de && !di ? '<span class="wk-none">暂无流水</span>' : '') +
        '</div></div>' +
        '<div class="cal-items wk-items' + (items.length ? '' : ' is-empty') + '">' +
        (items.length
          ? items.map(function (r) { return itemHTML(p, r); }).join('')
          : '<div class="wk-empty"><b>无记录</b><span>点右下角 ＋ 记一笔</span></div>') +
        '</div>' +
        '<div class="wk-foot">' +
        '<div class="wk-bar">' +
        (tot ? '<i class="wkb-out" style="width:' + (de / tot * 100).toFixed(1) + '%"></i>' +
          '<i class="wkb-in" style="width:' + (di / tot * 100).toFixed(1) + '%"></i>' : '') +
        '</div>' +
        '<span class="wk-foot-txt">' + (items.length
          ? (expOnly ? items.length + ' 笔'
            : items.length + ' 笔 · 净 ' + (net >= 0 ? '+' : '−') + fmtChip(Math.abs(net)))
          : '暂无流水') + '</span>' +
        '</div>' +
        '<button type="button" class="cal-add" data-add="' + key + '" aria-label="在 ' + key + ' 新增">+</button>' +
        '</div>';
    }
    box.innerHTML = html;
    /* 一列不到 200px，两块式塞不下名称：整列一行一条，底部汇总条的高度先扣掉。
       行高上限放到 64px，条少时把整列铺满，条多时也不至于挤成一条线。 */
    for (var c = 0; c < box.children.length; c++) {
      var col = box.children[c];
      var list = col.querySelector('.cal-items');
      if (list && list.querySelector('.cal-item')) fitStack(col, list, '.wk-head', 1, 28, 64, '.wk-foot', false);
    }
  }

  /* 同期对比（v1.18.8）：本月 / 上月同期 / 今年月均 三档放在同一张卡里，共用一把尺；
     右上角两枚药丸直接写「较上月」「较月均」的涨跌与省/多花金额。
     底部近 12 月同期走势：纵轴只在 [最低月, 最高月] 之间放大（非从 0 起），
     让月与月的差距一眼看得出；点月份跳到那个月同一天，悬浮看金额。
     口径：各月只累到 min(查看日号, 当月天数)，只用支出；今年月均 = 1 月～查看月
     各月「同一天为止」的累计之和 ÷ 月份数（历史年份按整年），不是完整月均。 */
  function dayCompHTML(key) {
    var byDate = {};
    allRecords().forEach(function (r) {
      if (r.type !== 'income') byDate[r.date] = (byDate[r.date] || 0) + r.amount;
    });
    var d0 = new Date(key + 'T00:00:00');
    var comp = [];
    for (var co = 11; co >= 0; co--) {
      var cm0 = new Date(d0.getFullYear(), d0.getMonth() - co, 1);
      var cmDim = new Date(cm0.getFullYear(), cm0.getMonth() + 1, 0).getDate();
      var cmUp = Math.min(d0.getDate(), cmDim), cmSum = 0;
      for (var cdd = 1; cdd <= cmUp; cdd++) {
        cmSum += byDate[dateKey(new Date(cm0.getFullYear(), cm0.getMonth(), cdd))] || 0;
      }
      comp.push({ d: cm0, sum: round(cmSum), upto: cmUp });
    }
    var cur = comp[comp.length - 1], last = comp[comp.length - 2];
    /* 今年月均：1 月～查看月，每月都只算到同一天（短月封顶月底），再 ÷ 月份数；
       看往年则按整年 12 个月。和「本月同期 / 上月同期」口径一致，不是完整月均 */
    var todayY = new Date().getFullYear();
    var statY = d0.getFullYear(), statM = d0.getMonth() + 1;
    var yearN = statY === todayY ? statM : 12;
    var yearSum = 0;
    for (var ym = 1; ym <= yearN; ym++) {
      var yDim = new Date(statY, ym, 0).getDate();
      var yUp = Math.min(d0.getDate(), yDim);
      for (var yd = 1; yd <= yUp; yd++) {
        yearSum += byDate[dateKey(new Date(statY, ym - 1, yd))] || 0;
      }
    }
    var yearAvg = yearN ? round(yearSum / yearN) : 0;
    function shortY(v) {
      return v >= 10000 ? '¥' + (v / 10000).toFixed(v >= 100000 ? 0 : 1) + '万' : fmtBig(v);
    }
    /* 多花走红、少花走绿；不足半个点算持平 */
    function vs(curV, refV, noneTxt) {
      if (!(refV > 0)) return { cls: 'is-none', pct: '—', sub: curV > 0 ? noneTxt : '' };
      if (!(curV > 0)) return { cls: 'is-none', pct: '−100%', sub: '省 ' + shortY(refV) };
      var pct = (curV - refV) / refV * 100, diff = Math.abs(curV - refV);
      if (Math.abs(pct) < 0.5) return { cls: '', pct: '持平', sub: '' };
      if (pct > 0) return { cls: 'is-up', pct: '+' + pct.toFixed(0) + '%', sub: '多 ' + shortY(diff) };
      return { cls: 'is-down', pct: '−' + Math.abs(pct).toFixed(0) + '%', sub: '省 ' + shortY(diff) };
    }
    function relTxt(v, base) {
      if (!(v > 0) || !(base > 0)) return '';
      var pct = (v - base) / base * 100;
      if (Math.abs(pct) < 0.5) return ' · 与本月持平';
      return ' · 较本月 ' + (pct > 0 ? '+' : '−') + Math.abs(pct).toFixed(0) + '%';
    }
    /* 三档共用一把尺：本月条在任何一行都一样长，参照条的长短直接可比 */
    var scaleMax = Math.max(cur.sum, last.sum, yearAvg, 1);
    function barRow(name, val, isCur) {
      var w = val > 0 ? Math.max(2, val / scaleMax * 100) : 0;
      return '<div class="cmp-bar' + (isCur ? ' is-cur' : '') + '">' +
        '<span class="cmp-bar-k">' + name + '</span>' +
        '<span class="cmp-bar-track"><b style="width:' + w.toFixed(1) + '%;min-width:' +
        (val > 0 ? 3 : 0) + 'px"></b></span>' +
        '<span class="cmp-bar-v">' + shortY(val) + '</span></div>';
    }
    function deltaHTML(prefix, v, tip) {
      return '<span class="cmp-delta' + (v.cls ? ' ' + v.cls : '') + '" data-tip="' + esc(tip) + '">' +
        '<i>' + prefix + '</i><b>' + v.pct + '</b>' +
        (v.sub ? '<em>' + v.sub + '</em>' : '') + '</span>';
    }
    var vLast = vs(cur.sum, last.sum, '上月无支出');
    var vAvg = vs(cur.sum, yearAvg, '今年无支出');
    var lastTip = '上月 1–' + last.upto + ' 日已花 ' + shortY(last.sum);
    var avgTip = statY + ' 年 1–' + yearN + ' 月，每月 1–' + d0.getDate() + ' 日累计之和 ' +
      shortY(yearSum) + ' ÷ ' + yearN + ' 个月 = ' + shortY(yearAvg) +
      (statY === todayY ? '（本月未结束）' : '');
    var barsHTML =
      barRow('本月', cur.sum, true) +
      barRow('上月', last.sum, false) +
      barRow('今年月均', yearAvg, false);

    /* 近 12 月走势：纵轴只放大到 [最低月, 最高月]，月间差距才看得出来。
       v1.23.0 跟对比条并排放，高度收矮：固定 46px，底 12px 留给月名，折线画在 y=5..34 之间。 */
    var TR_H = 46, TR_BASE = 34, TR_TOP = 5;
    var vals = comp.map(function (x) { return x.sum; });
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    var span = hi - lo;
    function yOf(v) {
      if (hi === 0) return TR_BASE;
      return span > 0 ? TR_BASE - ((v - lo) / span) * (TR_BASE - TR_TOP) : (TR_BASE + TR_TOP) / 2;
    }
    var pts = comp.map(function (x, i) {
      return { x: (i + 0.5) / comp.length * 100, y: yOf(x.sum) };
    });
    var lineD = pts.map(function (p, i) {
      return (i ? 'L' : 'M') + p.x.toFixed(2) + ' ' + p.y.toFixed(1);
    }).join(' ');
    var areaD = lineD + ' L' + pts[pts.length - 1].x.toFixed(2) + ' ' + TR_BASE +
      ' L' + pts[0].x.toFixed(2) + ' ' + TR_BASE + ' Z';
    var trendCols = comp.map(function (x, i) {
      var isCur = i === comp.length - 1;
      var tip = x.d.getFullYear() + ' 年 ' + (x.d.getMonth() + 1) + ' 月 1–' + x.upto + ' 日' +
        (x.sum > 0 ? '已花 ' + shortY(x.sum) + (isCur ? '' : relTxt(x.sum, cur.sum)) : '无支出记录');
      var target = isCur ? '' : dateKey(new Date(x.d.getFullYear(), x.d.getMonth(), x.upto));
      return '<button type="button" class="cmp-tp-col' + (isCur ? ' is-cur' : '') + '"' +
        (target ? ' data-jump-day="' + target + '"' : '') +
        ' data-tip="' + esc(tip) + '" aria-label="' + esc(tip) + '">' +
        '<i class="cmp-tp-dot" style="bottom:' + (TR_H - pts[i].y).toFixed(1) + 'px"></i>' +
        '<span>' + (isCur ? '本月' : (x.d.getMonth() + 1) + '<i>月</i>') + '</span></button>';
    }).join('');
    var trendSvg = '<svg viewBox="0 0 100 ' + TR_H + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<defs><linearGradient id="cmpTpGrad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" style="stop-color:var(--primary);stop-opacity:.16"/>' +
      '<stop offset="1" style="stop-color:var(--primary);stop-opacity:0"/>' +
      '</linearGradient></defs>' +
      '<path class="cmp-tp-area" d="' + areaD + '"/>' +
      '<path class="cmp-tp-line" d="' + lineD + '"/></svg>';
    var axisHint = hi > 0
      ? '纵轴 ' + shortY(lo) + '–' + shortY(hi) + (lo > 0 ? ' · 非从 0 起' : '')
      : '近 12 月都没有支出记录';

    return '<div class="day-cmp">' +
      '<div class="cmp-cols">' +
      '<div class="cmp-left">' +
      '<div class="day-cmp-head">' +
      '<div><h4>同期对比</h4><span class="day-cmp-sub">各月同期 · 至 ' +
      (d0.getMonth() + 1) + '/' + d0.getDate() + '</span></div>' +
      '<b class="day-cmp-key"><i>本月同期</i>' + fmtYuan(cur.sum) + '</b>' +
      '</div>' +
      '<div class="cmp-deltas">' +
      deltaHTML('较上月', vLast, lastTip) +
      deltaHTML('较月均', vAvg, avgTip) +
      '</div>' +
      '<div class="cmp-bars">' + barsHTML + '</div>' +
      '</div>' +
      '<div class="cmp-trend">' +
      '<div class="cmp-trend-ttl" title="点月份可跳到该月同日">近 12 月同期走势<i>' + axisHint + '</i></div>' +
      '<div class="cmp-tp">' + trendSvg + trendCols + '</div>' +
      '</div>' +
      '</div></div>';
  }

  /* 天页「今日统计」：单列竖向五张卡，全部内联 SVG / CSS，带 hover 与点击跳日。
     近 7 日支出 / 今天花得多吗 / 还剩多少 / 当日分类构成 / 体重记录。 */
  function dayInsightsHTML(p, key, items, de) {
    var expOnly = state.filters.type === 'expense';
    var byDate = {};
    allRecords().forEach(function (r) {
      if (r.type !== 'income') byDate[r.date] = (byDate[r.date] || 0) + r.amount;
    });
    var d0 = new Date(key + 'T00:00:00');
    function at(off) {
      var d = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() - off);
      var k = dateKey(d);
      return { k: k, v: round(byDate[k] || 0), d: d };
    }
    /* 统一骨架：标题 + 关键读数同一行，图表独占下方整块高度 */
    function card(title, body, idx, extra, key) {
      return '<div class="ins-card' + (extra ? ' ' + extra : '') + '" style="--i:' + idx + '">' +
        '<div class="ins-top"><h4>' + title + '</h4>' + (key || '') + '</div>' +
        '<div class="ins-body">' + body + '</div></div>';
    }

    /* 1) 近 7 日支出：折线 + 淡填充，点/线都能悬浮看数、点击跳日 */
    var WD = ['日', '一', '二', '三', '四', '五', '六'];
    var week = [], max7 = 1, min7 = 0;
    for (var w = 6; w >= 0; w--) {
      var y = at(w); week.push(y);
      if (y.v > max7) max7 = y.v;
      if (y.v < min7) min7 = y.v;
    }
    /* 近 7 日支出：七根柱子，今天单独一种色并标「今天」；整根柱可点跳到那天。
       折线那版图上七个点只有 2.4px，既看不出高低也点不中 —— 换成柱就都能了。 */
    var bars7 = week.map(function (h, i) {
      var isToday = i === 6;
      var hgt = Math.max(4, h.v / max7 * 100);
      var label = h.k + ' 支出 ' + fmtYuan(h.v) + (isToday ? '（今天）' : '');
      return '<button type="button" class="ins-wd' + (isToday ? ' is-today' : '') + '"' +
        ' data-jump-day="' + h.k + '" data-tip="' + esc(label) + '"' +
        ' aria-label="' + esc(label) + '" style="--h:' + hgt.toFixed(1) + '%">' +
        '<b style="height:' + hgt.toFixed(1) + '%"></b>' +
        '<span>' + (isToday ? '今天' : WD[h.d.getDay()]) + '</span></button>';
    }).join('');
    var line7 = '<div class="ins-wds">' + bars7 + '</div>';

    /* 3) 本月累计 / 今年收支：本月剩余拿近 6 个完整月的月均当参照，
       今年结余直接是当年收入减支出 —— 两个口径都写在卡片脚注里 */
    var dim = new Date(d0.getFullYear(), d0.getMonth() + 1, 0).getDate();
    var elapsed = d0.getDate(), mtd = 0, mDays = 0;
    for (var md = 0; md < elapsed; md++) {
      var dd = new Date(d0.getFullYear(), d0.getMonth(), 1 + md);
      var vv = round(byDate[dateKey(dd)] || 0);
      mtd += vv;
      if (vv > 0) mDays++;
    }
    var monthBudget = 0, monthN = 0;
    for (var back = 1; back <= 6; back++) {
      var bm = new Date(d0.getFullYear(), d0.getMonth() - back, 1);
      var bdim = new Date(bm.getFullYear(), bm.getMonth() + 1, 0).getDate(), bsum = 0;
      for (var bd = 1; bd <= bdim; bd++) bsum += round(byDate[dateKey(new Date(bm.getFullYear(), bm.getMonth(), bd))] || 0);
      if (bsum > 0) { monthBudget += bsum; monthN++; }
    }
    monthBudget = monthN ? monthBudget / monthN : (mtd > 0 ? mtd / Math.max(1, elapsed) * dim : 0);
    /* 当前年结余 = 当年已入账收入 − 当年支出，就是这一年真正赚下的钱。
       旧口径拿往年支出均值当"年预算"，算出来只是"花超没超"，不是结余，已废弃。 */
    /* v1.0.61：三行都按「截至当前查看日」累计，翻日 / 翻月都会跟着变，
       不再是写死到今天整月整年的数。用 dateKey 字符串比较，不依赖时区。 */
    var dayKey = dateKey(d0);
    var yYear = String(d0.getFullYear()), yInc = 0, yExp = 0;
    allRecords().forEach(function (r) {
      var dk = String(r.date || '');
      if (dk.slice(0, 4) !== yYear || dk > dayKey) return;
      if (r.type === 'income') yInc += r.amount; else yExp += r.amount;
    });
    var mKey = yYear + '-' + ('0' + (d0.getMonth() + 1)).slice(-2);
    var mInc = 0, mExp = 0;
    allRecords().forEach(function (r) {
      var dk = String(r.date || '');
      if (dk.slice(0, 7) !== mKey || dk > dayKey) return;
      if (r.type === 'income') mInc += r.amount; else mExp += r.amount;
    });
    var mNow = round(mInc - mExp);
    /* v1.0.48：条长一律表达「还剩多少 / 参照多少」，不再是花掉的比例。
       超支时剩余为负，条子落到 0，金额那侧照旧显示「超支 ¥X」。 */
    function leftPct(left, base) {
      return base > 0 ? Math.max(0, Math.min(100, left / base * 100)) : 0;
    }
    var mLeft = round(monthBudget - mtd), yLeft = round(yInc - yExp);
    var mNowPct = leftPct(mNow, mInc);
    var mLeftPct = leftPct(mLeft, monthBudget);
    var yLeftPct = leftPct(yLeft, yInc);

    /* 2b) 今天花得多吗：只回答一个问题——今天这笔，跟本月平常的日子比算多算少。
       一根横条把「今天」放在「本月单日最高」的刻度上，日均位置打一个刻度点，
       脚注给出本月消费日排名与最高那一天，全部是可核对的具体数。 */
    var monthDaily = mDays > 0 ? mtd / mDays : (elapsed > 0 ? mtd / elapsed : 0);
    var mdayList = [];
    for (var q = 1; q <= dim; q++) {
      var qk = dateKey(new Date(d0.getFullYear(), d0.getMonth(), q));
      mdayList.push({ k: qk, v: round(byDate[qk] || 0) });
    }
    var mPeak = mdayList.reduce(function (m, x) { return x.v > m.v ? x : m; }, { k: '', v: 0 });
    var spentDays = mdayList.filter(function (x) { return x.v > 0; });
    var higherThan = spentDays.filter(function (x) { return x.v > de; }).length;
    var mRank = de > 0 ? higherThan + 1 : 0;
    /* 刻度按「3 倍日均」封顶，不拿本月最高值当满格 ——
       一个月里只要有一天大额，其余日子就全挤在条子最左边，看着像没花 */
    var scaleMax = Math.max(monthDaily * 3, de, 1);
    var todayPct = Math.max(1.5, Math.min(100, de / scaleMax * 100));
    var avgPct = Math.max(0, Math.min(100, monthDaily / scaleMax * 100));
    var timesAvg = monthDaily > 0 ? de / monthDaily : 0;
    var todayTone = de > monthDaily * 1.05 ? 'is-up' : (de < monthDaily * .95 ? 'is-down' : '');
    var cmpKey = '<span class="ins-key ' + todayTone + '">' +
      (monthDaily > 0 ? timesAvg.toFixed(1) + '×' : '—') + '</span>';
    var cmpCard =
      '<div class="ins-today">' +
      '<div class="it-capline">今天 ' + fmtYuan(de) + ' · 日均 ' + fmtYuan(monthDaily) + '</div>' +
      '<div class="it-bar" data-tip="' + esc('今天 ' + fmtYuan(de) + ' · 本月日均 ' + fmtYuan(monthDaily) +
        ' · 本月单日最高 ' + fmtYuan(mPeak.v)) + '">' +
      '<i style="width:' + todayPct.toFixed(1) + '%"></i>' +
      '<u style="left:' + avgPct.toFixed(1) + '%"></u></div>' +
      '<div class="it-foot"><span>' +
      (spentDays.length ? '本月 ' + spentDays.length + ' 个消费日里第 ' + mRank + ' 多' : '本月还没有支出') +
      '</span><span>' + (mPeak.v > 0 ? '最高 ' + fmtBig(mPeak.v) : '') + '</span></div>' +
      '</div>';

    /* 4) 当日分类构成：一条堆叠横条 + 前三名图例 */
    var catSum = {}, catTotal = 0;
    items.forEach(function (r) {
      if (r.type === 'income') return;
      catSum[r.category] = (catSum[r.category] || 0) + r.amount;
      catTotal += r.amount;
    });
    var catList = Object.keys(catSum).sort(function (a, b) { return catSum[b] - catSum[a]; });
    var stack = catList.map(function (c) {
      var pct = catTotal > 0 ? catSum[c] / catTotal * 100 : 0;
      return '<i data-tip="' + esc(c + ' ' + fmtYuan(catSum[c]) + ' · ' + pct.toFixed(0) + '%') +
        '" style="width:' + pct.toFixed(1) + '%;background:' + catFill(p, catColor(p, c)) + '"></i>';
    }).join('');
    var legend = catList.slice(0, 3).map(function (c) {
      var pct = catTotal > 0 ? catSum[c] / catTotal * 100 : 0;
      return '<span><i style="background:' + catFill(p, catColor(p, c)) + '"></i>' + esc(c) +
        '<b>' + fmtBig(catSum[c]) + ' · ' + pct.toFixed(0) + '%</b></span>';
    }).join('');
    var catCard = catList.length
      ? '<div class="ins-stack">' + stack + '</div><div class="ins-legend">' + legend + '</div>'
      : '<div class="ins-none">今天还没有支出分类</div>';

    /* 5) 体重记录：一条读数 + 一个变化量 + 一条迷你线。
       以前是「大数字 / 一行灰字 / 线飘在右边」三块各说各的，
       现在收成三层：读数与变化量对齐、线独占一行、底下补区间。 */
    var w = state.store.weights || {};
    var wkeys = Object.keys(w).filter(function (k) {
      return /^\d{4}-\d{2}-\d{2}$/.test(k) && isFinite(Number(w[k]));
    }).sort();
    var cur = w[key] ? Number(w[key]) : 0;
    var prevKeys = wkeys.filter(function (k) { return k < key; });
    var prev = prevKeys.length ? Number(w[prevKeys[prevKeys.length - 1]]) : 0;
    var lastKey = wkeys.length ? wkeys[wkeys.length - 1] : '';
    var show = cur || (lastKey ? Number(w[lastKey]) : 0);
    /* 变化量：今天有记录就跟上一次比；没有就跟最近两次比 */
    var delta = 0;
    if (cur && prev) delta = cur - prev;
    else if (!cur && wkeys.length > 1) delta = Number(w[lastKey]) - Number(w[wkeys[wkeys.length - 2]]);
    var wWhen = cur ? '今日' : (lastKey ? '最近一次 · ' + lastKey.slice(5).replace('-', '/') : '');
    /* 不画折线：最近 7 次直接列成「数值 / 小柱 / 日期」，一眼能读出每次是多少 */
    var last7 = wkeys.slice(-7).map(function (k) { return { k: k, v: Number(w[k]) }; });
    var wLast = last7.map(function (x) { return x.v; });
    var wlo = wLast.length ? Math.min.apply(null, wLast) : 0;
    var whi = wLast.length ? Math.max.apply(null, wLast) : 1;
    var wSeq = last7.length
      ? '<div class="iw-seq">' + last7.map(function (x, i) {
          var pct = 12 + ((x.v - wlo) / Math.max(.1, whi - wlo)) * 76;
          return '<div class="iw-seq-item' + (i === last7.length - 1 ? ' is-last' : '') + '">' +
            '<b>' + x.v.toFixed(1) + '</b>' +
            '<i style="height:' + pct.toFixed(1) + '%"></i>' +
            '<span>' + esc(String(x.k).slice(5).replace('-', '/')) + '</span></div>';
        }).join('') + '</div>'
      : '';
    var dCls = Math.abs(delta) < .05 ? 'is-flat' : (delta > 0 ? 'is-up' : 'is-down');
    var weightDelta = Math.abs(delta) >= .05
      ? '<em class="iw-delta ' + dCls + '">' + (delta > 0 ? '▲' : '▼') + ' ' + Math.abs(delta).toFixed(1) + '</em>'
      : '<em class="iw-delta is-flat">—</em>';
    var weightKey = wkeys.length
      ? '<span class="ins-key">' + show.toFixed(1) + '<i>kg</i></span>' + weightDelta
      : '';
    var weightCard = wkeys.length
      ? '<div class="ins-weight" data-focus-weight="1" title="点这里跳到体重输入框">' +
        wSeq +
        '<div class="iw-foot"><span>' + wWhen + '</span>' +
        '<span>最近 ' + wLast.length + ' 次 · ' + wlo.toFixed(1) + '–' + whi.toFixed(1) + '</span></div>' +
        '</div>'
      : '<div class="iw-empty" data-focus-weight="1"><b>还没记过体重</b><span>点这里记第一条</span></div>';

    /* 3) 还剩多少：一行一件事。标题在左、结论在右，横条只表达"已经用掉多少"，
       下面一行写清参照与分子分母，不用再猜百分比是谁比谁。 */
    function compactY(v) {
      var n = Math.abs(v) || 0;
      return n >= 10000 ? (v / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万' : fmtChip(v);
    }
    var restCard =
      '<div class="ins-rest">' +
      '<div class="ir-line"><span>过往对比</span><b class="' + (mLeft < 0 ? 'is-over' : '') + '">' +
      (mLeft < 0 ? '超支 ' + fmtYuan(-mLeft) : fmtYuan(mLeft)) + '</b></div>' +
      '<div class="ir-bar" data-tip="' + esc('剩余 ' + fmtYuan(mLeft) + ' / 近 6 月月均 ' + fmtYuan(monthBudget) + ' · 剩 ' + mLeftPct.toFixed(0) + '%') +
      '"><i style="width:' + mLeftPct.toFixed(1) + '%"></i></div>' +
      '<div class="ir-note">已花 ' + fmtYuan(mtd) + ' · 近 6 月月均 ' + fmtYuan(monthBudget) +
      ' · 剩 ' + mLeftPct.toFixed(0) + '%</div>' +
      /* v1.18.0 隐私：「本月剩余」「年度结余」都要拿收入当分母，筛选到支出时整段不渲染 */
      (expOnly ? '' :
      '<div class="ir-line is-now"><span>本月剩余</span><b class="' + (mNow < 0 ? 'is-over' : '') + '">' +
      (mNow < 0 ? '超支 ' + fmtYuan(-mNow) : fmtYuan(mNow)) + '</b></div>' +
      '<div class="ir-bar is-now" data-tip="' + esc('本月剩余 ' + fmtYuan(mNow) + ' / 本月收 ' + fmtYuan(mInc) + ' · 剩 ' + mNowPct.toFixed(0) + '%') +
      '"><i style="width:' + mNowPct.toFixed(1) + '%"></i></div>' +
      '<div class="ir-note">截至 ' + (d0.getMonth() + 1) + '/' + d0.getDate() +
      ' · 收 ' + fmtYuan(mInc) + ' · 支 ' + fmtYuan(mExp) +
      ' · 剩 ' + mNowPct.toFixed(0) + '%</div>' +
      '<div class="ir-line is-year"><span>年度结余</span><b class="' + (yLeft < 0 ? 'is-over' : '') + '">' +
      (yLeft < 0 ? '超支 ' + fmtYuan(-yLeft) : fmtYuan(yLeft)) + '</b></div>' +
      '<div class="ir-bar is-year" data-tip="' + esc('年度结余 ' + fmtYuan(yLeft) + ' / 今年收 ' + fmtYuan(yInc) + ' · 剩 ' + yLeftPct.toFixed(0) + '%') +
      '"><i style="width:' + yLeftPct.toFixed(1) + '%"></i></div>' +
      '<div class="ir-note">截至 ' + (d0.getMonth() + 1) + '/' + d0.getDate() +
      ' · 收 ' + compactY(yInc) + ' · 支 ' + compactY(yExp) +
      ' · 存下 ' + yLeftPct.toFixed(0) + '%</div>') +
      '</div>';

    return card('近 7 日支出', line7, 0, '',
        '<span class="ins-key">' + fmtYuan(de) + '</span>') +
      card('今天花得多吗', cmpCard, 1, '', cmpKey) +
      card('还剩多少', restCard, 2, '',
        '<span class="ins-key' + ((expOnly ? mLeft : mNow) < 0 ? ' is-over' : '') + '">' +
        fmtYuan(expOnly ? mLeft : mNow) + '</span>') +
      card('当日分类构成', catCard, 3, '',
        '<span class="ins-key">' + fmtYuan(catTotal) + '</span>') +
      card('体重记录', weightCard, 4, 'is-weight', weightKey);
  }

  /* 左栏内容随当天分类数变化：先按紧凑排版，仍超高就整体等比缩小，
     永远不出现上下滚动。两次测量是因为加宽后行会变少，缩放比要重算。 */
  function fitDaySide() {
    var side = document.querySelector('.day-side');
    var inner = side && side.querySelector('.ds-inner');
    if (!inner || !side.clientHeight) return;
    inner.style.transform = 'none';
    inner.style.width = '100%';
    var have = side.clientHeight, need = inner.scrollHeight;
    if (need <= have + 1) { side.classList.remove('is-scroll'); return; }
    var k = Math.max(.72, have / need);
    inner.style.width = (100 / k).toFixed(3) + '%';
    var need2 = inner.scrollHeight || need;
    var k2 = Math.max(.72, Math.min(1, have / need2));
    inner.style.width = (100 / k2).toFixed(3) + '%';
    inner.style.transform = 'scale(' + k2.toFixed(4) + ')';
    /* 缩到 0.72 还装不下（1366×768 这种矮屏）：允许左栏自己滚，
       不然表单下半截被 overflow:hidden 直接切掉，金额和保存都摸不到 */
    var fits = inner.getBoundingClientRect().height <= have + 1;
    side.classList.toggle('is-scroll', !fits);
  }
  /* ---------------- 每月固定支出（#13） ----------------
     口径：同名目在最近账里至少出现在 3 个不同月份，且最高额 / 最低额 ≤ 1.25，
     日期取各次的中位数当「通常几号」。金额忽大忽小的同名目不算固定支出
     （比如「超市」每月都买，但金额浮动，不该被当成账单提醒）。
     只在「查看今天」且这个月还没记过同名目、且已过通常日时提醒。 */
  function fixedMonthly() {
    var byNote = {};
    allRecords().forEach(function (r) {
      if (r.type === 'income') return;
      var k = String(r.note || '').trim();
      if (!k) return;
      (byNote[k] = byNote[k] || []).push(r);
    });
    var out = [];
    Object.keys(byNote).forEach(function (k) {
      var rs = byNote[k], months = {}, lo = Infinity, hi = 0, days = [];
      rs.forEach(function (r) {
        months[String(r.date).slice(0, 7)] = 1;
        if (r.amount < lo) lo = r.amount;
        if (r.amount > hi) hi = r.amount;
        days.push(Number(String(r.date).slice(8, 10)) || 1);
      });
      if (Object.keys(months).length < 3) return;
      if (!(lo > 0) || hi / lo > 1.25) return;
      days.sort(function (a, b) { return a - b; });
      var last = rs[rs.length - 1];
      out.push({
        note: k, amount: last.amount, category: last.category, sub: last.sub,
        day: days[Math.floor(days.length / 2)]
      });
    });
    /* 金额大的排前面：房租、宽带比一杯咖啡更值得提醒 */
    out.sort(function (a, b) { return b.amount - a.amount; });
    return out;
  }

  /* ---------------- 每月固定支出 · 常备提醒（v1.14.0） ----------------
     以前这块只在「看今天」的天页面里出现，而且最多列 3 条。房租、宽带、
     话费按金额排在前面，金额最小的短信费 / 订阅永远轮不到显示 —— 每月都漏。
     现在挪到网格上方，做成一条常备提示：只要当前这段（天 / 周 / 月 / 年）
     覆盖到今天，就把这个月「过了通常日、还没记」的固定支出全部列出来，
     并标出已过几天。提醒只跟「这个月记没记」有关，不会因为那天没打开 App 消失。 */
  var dueExpanded = false;
  function renderDueStrip() {
    var box = $('dueStrip');
    dueList = [];
    if (!box) return;
    box.hidden = true;
    box.innerHTML = '';
    var b = rangeBounds(), now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    /* 只在「这一段里包含今天」时提醒：翻看旧月份不该被催账 */
    if (today < b.from || today > b.to) return;
    var ty = today.getFullYear(), tm = today.getMonth() + 1, td = today.getDate();
    var mk = ty + '-' + (tm < 10 ? '0' + tm : tm), paid = {};
    allRecords().forEach(function (r) {
      if (r.type !== 'income' && String(r.date || '').slice(0, 7) === mk) {
        paid[String(r.note || '').trim()] = 1;
      }
    });
    dueList = fixedMonthly().filter(function (f) { return f.day <= td && !paid[f.note]; });
    /* 排「欠得最久」的在前：散在月初的房租比月底才到的宽带更该先记 */
    dueList.sort(function (x, y) { return x.day - y.day || y.amount - x.amount; });
    if (!dueList.length) { dueExpanded = false; return; }
    var LIMIT = 3;
    var shown = dueExpanded ? dueList : dueList.slice(0, LIMIT), rest = dueList.length - shown.length;
    box.innerHTML =
      '<span class="du-lab">' +
      '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 7v5l3 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="12" r="8.2" stroke="currentColor" stroke-width="1.8"/></svg>' +
      '每月固定</span>' +
      '<span class="du-cnt">' + tm + ' 月还差 ' + dueList.length + ' 笔没记</span>' +
      '<div class="du-rows">' + shown.map(function (f, i) {
        var over = td - f.day;
        return '<button type="button" class="du-row" data-due="' + i + '" title="按通常日子补记「' + esc(f.note) + '」">' +
          '<b>' + esc(f.note) + '</b>' +
          '<i>' + f.day + ' 号 · ' + fmtYuan(f.amount) + '</i>' +
          '<em>' + (over > 0 ? '已过 ' + over + ' 天' : '就是今天') + '</em></button>';
      }).join('') + '</div>' +
      (rest > 0 ? '<button type="button" class="du-more" data-due-more="1">还有 ' + rest + ' 笔</button>' : '') +
      (dueExpanded && dueList.length > LIMIT ? '<button type="button" class="du-more" data-due-less="1">收起</button>' : '');
    box.hidden = false;
  }

  /* 从「每月固定」提醒点进来的补记。补完不能把视图拽到那个历史日期 ——
     提醒只显示在「今天」，一拽走其余几条就跟着消失了，等于补一条丢一条。
     关弹窗（取消）时也要复位，否则下一次普通记账会误判成补记、不再定位新记录。 */
  var dueSaveOnce = false;

  /* 打开记账弹窗并预填。不直接给 openModal 传伪记录：
     那样它会以为在编辑、把「删除」按钮亮出来，而这条记录并不存在。 */
  function prefillEntry(o) {
    openModal(null, o.date || todayStr());
    if ($('fNote')) $('fNote').value = o.note || '';
    if ($('fAmount')) $('fAmount').value = o.amount ? String(o.amount) : '';
    if (o.type && o.type !== state.entryType) setEntryType(o.type);
    var sel = $('fCategory');
    if (sel && o.category) {
      var found = false;
      for (var i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === o.category) { sel.selectedIndex = i; found = true; break; }
      }
      if (!found) { sel.add(new Option(o.category, o.category)); sel.value = o.category; }
      paintSelect(sel);
      fillSubOptions(o.sub);
    }
  }

  function renderDayBoard(p, board) {
    var box = $('calDayBoard');
    if (!box) return;
    var key = dateKey(anchorDate());
    var items = board.filter(function (r) { return r.date === key; });
    var de = 0, di = 0;
    items.forEach(function (r) {
      if (r.type === 'income') { di += r.amount; return; }
      de += r.amount;
    });
    var net = di - de;
    var expOnly = state.filters.type === 'expense';

    /* 当日明细：一个种类占一整行，行内把该类的每一笔做成可编辑的小胶囊 */
    var groups = {};
    items.forEach(function (r) {
      var g = r.type === 'income' ? '收入' : (r.category || '其它');
      if (!groups[g]) groups[g] = { name: g, rows: [], total: 0 };
      groups[g].rows.push(r);
      groups[g].total += r.amount;
    });
    /* 分组排序跟月/周格子同一口径：餐饮 → 日常 → 交通 → 服饰 → 娱乐 → 收入 */
    var order = Object.keys(groups).sort(function (a, b) {
      function rk(n) {
        if (n === '收入') return EXPENSE_CATS.length;
        var i = EXPENSE_CATS.indexOf(n);
        return i < 0 ? EXPENSE_CATS.length : i;
      }
      return rk(a) - rk(b);
    });
    /* v1.0.41：同一分类里按「记下的先后」排 —— 先记的在左，后记的接在后面。
       记录里没有独立时间字段，用 allRecords() 的原始下标当序号就够准：
       SEED 先入、本地新增按 added 数组顺序追加，正是写入顺序。 */
    var seqMap = {};
    allRecords().forEach(function (r, i) { if (seqMap[r.id] === undefined) seqMap[r.id] = i; });
    var catRowsHTML = order.map(function (g) {
      var gr = groups[g];
      gr.rows = gr.rows.slice().sort(function (a, b) { return (seqMap[a.id] || 0) - (seqMap[b.id] || 0); });
      var col = g === '收入' ? p.income : catColor(p, g);
      var ink = catInk(p, col);
      var chips = gr.rows.map(function (r) { return itemHTML(p, r); }).join('');
      return '<div class="dl-cat' + (g === '收入' ? ' is-inc' : '') + '" style="--c:' + col + ';--ink:' + ink + '">' +
        '<span class="dlc-bar"></span>' +
        '<div class="dlc-name"><b>' + esc(g) + '</b><i>' + gr.rows.length + ' 笔</i></div>' +
        '<div class="dlc-recs">' + chips + '</div>' +
        '<em class="dlc-total">' + (g === '收入' ? '+' : '−') + fmtYuan(gr.total) + '</em>' +
        '</div>';
    }).join('');
    if (!catRowsHTML) {
      /* 空日子：只留「本月花在哪」（分类构成）和一句记账节奏结论。
         预算余量条 / 本月累计 / 本月日均 / 上次记账已按用户要求移除，
         不再和右侧「还剩多少」等卡片重复。 */
      var dRef = new Date(key + 'T00:00:00');
      var ym = key.slice(0, 7);
      var dim = new Date(dRef.getFullYear(), dRef.getMonth() + 1, 0).getDate();
      var dayHit = {}, hitDays = 0, bestRun = 0, run = 0;
      allRecords().forEach(function (r) {
        if (r.type === 'income' || !r.date) return;
        if (String(r.date).slice(0, 7) !== ym) return;
        var dd = Number(String(r.date).slice(8, 10));
        if (dd >= 1 && dd <= dim) dayHit[dd] = true;
      });
      for (var dn = 1; dn <= dim; dn++) {
        if (dayHit[dn]) { hitDays++; run++; if (run > bestRun) bestRun = run; } else run = 0;
      }
      /* 本月分类构成：口径 = 支出 / 本月 / 截至查看日，
         取前六，剩下的并成一条「其他 N 类」。颜色直接用筛选条那套分类色，
         和统计页的支出构成、日历格子是同一个色。 */
      var catSum = {}, catTotal = 0;
      allRecords().forEach(function (r) {
        if (r.type === 'income' || !r.date) return;
        var rk = String(r.date);
        if (rk.slice(0, 7) !== ym || rk > key) return;
        var cc = r.category || '其它';
        catSum[cc] = (catSum[cc] || 0) + r.amount;
        catTotal += r.amount;
      });
      var catN = Object.keys(catSum).length;
      var mCats = Object.keys(catSum).map(function (cc) {
        return { c: cc, v: catSum[cc] };
      }).sort(function (x, y) {
        return y.v - x.v || EXPENSE_CATS.indexOf(x.c) - EXPENSE_CATS.indexOf(y.c);
      });
      if (mCats.length > 6) {
        var restN = mCats.length - 5, restV = 0;
        for (var ri = 5; ri < mCats.length; ri++) restV += mCats[ri].v;
        mCats = mCats.slice(0, 5);
        mCats.push({ c: '其他 ' + restN + ' 类', v: restV, rest: true });
      }
      var catsHTML = (mCats.length && catTotal > 0)
        ? '<div class="de-cats">' +
          '<div class="de-cats-top"><span>本月花在哪</span>' +
          '<i>' + catN + ' 类 · ' + fmtMoney(catTotal) + '</i></div>' +
          '<div class="de-cats-bar">' + mCats.map(function (o) {
            var oc = o.rest ? 'var(--muted)' : catColor(p, o.c);
            return '<i style="--c:' + oc + ';--w:' + (o.v / catTotal * 100).toFixed(2) + '%"></i>';
          }).join('') + '</div>' +
          '<div class="de-cats-legend">' + mCats.map(function (o) {
            var oc = o.rest ? 'var(--muted)' : catColor(p, o.c);
            var inner = '<span>' + esc(o.c) + '</span><b>' + fmtMoney(o.v) + '</b>';
            if (o.rest) return '<span class="de-cl is-rest" style="--c:' + oc + '">' + inner + '</span>';
            return '<button type="button" class="de-cl" style="--c:' + oc + '"' +
              ' data-de-cat="' + esc(o.c) + '"' +
              ' data-de-y="' + dRef.getFullYear() + '"' +
              ' data-de-m="' + (dRef.getMonth() + 1) + '"' +
              ' title="看「' + esc(o.c) + '」这个月的明细">' + inner + '</button>';
          }).join('') + '</div>' +
          '</div>'
        : '';
      var actionHint = hitDays > 0
        ? '本月记了 ' + hitDays + ' 天 · 最长连着 ' + bestRun + ' 天'
        : '这个月还没记过一笔，从今天开始';
      catRowsHTML =
        '<div class="day-empty">' +
        '<div class="de-head">' +
        '<span class="de-ico"><svg class="empty-ico" viewBox="0 0 24 24" aria-hidden="true">' +
        '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="M9 15h6"/></svg></span>' +
        '<div class="de-title"><strong>这天还没有记录</strong>' +
        '<span>先记一笔，明细和图表就跟着动起来</span></div>' +
        '</div>' +
        catsHTML +
        '<p class="de-hint">' + actionHint + '</p>' +
        '</div>';
    }

    quickCatManual = false;
    var qIdx = quickType === 'income' ? 1 : 0;
    var quickHTML =
      '<form class="ds-quick" id="quickEntryForm" novalidate>' +
      '<h4>＋ 记一笔 <span>' + esc(key) + '</span></h4>' +
      '<input type="hidden" id="qDate" value="' + esc(key) + '">' +
      '<div class="seg dq-seg" id="qTypeSeg" role="group" aria-label="收支类型" data-active="' + qIdx +
      '" style="--seg-n:2;--seg-i:' + qIdx + '">' +
      '<span class="seg-ind" aria-hidden="true"></span>' +
      '<button type="button" data-qtype="expense"' + (qIdx === 0 ? ' class="is-active"' : '') + '>− 支出</button>' +
      '<button type="button" data-qtype="income"' + (qIdx === 1 ? ' class="is-active"' : '') + '>＋ 收入</button>' +
      '</div>' +
      /* 顺序照他改的来：先说内容（写的时候顺手就把分类认出来了），
         分类子类其次，金额压到最后一行跟保存并排 */
      '<label class="dq-note"><span>内容</span><input type="text" id="qNote" maxlength="40" placeholder="例如：午餐 35、房租 2800" autocomplete="off"></label>' +
      '<div class="dq-row">' +
      '<label><span>分类</span><select id="qCategory"></select></label>' +
      '<label><span>子类</span><select id="qSub"></select></label>' +
      '</div>' +
      '<div class="dq-bottom">' +
      '<div class="dq-amount"><i>¥</i><input type="number" id="qAmount" inputmode="decimal" step="0.01" min="0.01" placeholder="0.00" required autocomplete="off" aria-label="金额"></div>' +
      '<button type="submit" class="btn btn-primary">保存这笔</button>' +
      '</div>' +
      '<p class="dq-error" id="qError" hidden></p>' +
      '</form>';

    var wVal = (state.store.weights || {})[key];
    var weightHTML =
      '<form class="ds-weight" id="weightForm" novalidate>' +
      '<span class="dw-label">体重</span>' +
      '<input type="hidden" id="weightDate" value="' + esc(key) + '">' +
      '<input type="number" id="weightInput" step="0.1" min="20" max="300" value="' + (wVal || '') +
      '" placeholder="—" autocomplete="off" aria-label="体重（kg）">' +
      '<b class="dw-unit">kg</b>' +
      '<button type="submit" class="dw-save">记录</button>' +
      (wVal ? '<button type="button" class="dw-clear" id="weightClear" title="删除这天的体重" aria-label="删除这天的体重">×</button>' : '') +
      '</form>';

    /* 「今日统计」按内容签名复用 DOM：轮询 / 筛选重绘时只要数据没变，
       节点原样保留，insIn 入场动画不会重播 —— 这是消除自动闪烁的关键。 */
    /* 搜索 / 分类筛选只改 items（当日明细），「今日统计」用的是 allRecords 全量，
       所以签名里绝不能含 items / de / di —— 否则每敲一个字就重建一次、动画重播。
       数据真变化由 storeRev 捕捉，日期变化由 key 捕捉。 */
    var insSig = [key, document.documentElement.getAttribute('data-theme'), storeRev, expOnly ? 'e' : 'a'].join('|');
    var oldIns = box.querySelector('.day-ins-col .day-insights');
    var reuseIns = (oldIns && oldIns.getAttribute('data-sig') === insSig) ? oldIns : null;
    if (reuseIns && reuseIns.parentNode) reuseIns.parentNode.removeChild(reuseIns);

    var d = new Date(key + 'T00:00:00');
    var isWeekend = d.getDay() === 0 || d.getDay() === 6;
    /* v1.0.73：这一页是不是今天，要在日期上直接看得见。
       是今天给实心「今天」，不是就给「昨天 / 3 天前 / 明天」这种相对说法，
       这样既说明「不是今天」，也顺带告诉你差多远，不用再去点顶部按钮确认。 */
    var todayKey = todayStr();
    var dayDiff = Math.round((new Date(key + 'T00:00:00') - new Date(todayKey + 'T00:00:00')) / 86400000);
    var isToday = key === todayKey;
    var whenText = isToday ? '今天'
      : dayDiff === -1 ? '昨天' : dayDiff === 1 ? '明天'
      : dayDiff < 0 ? (-dayDiff) + ' 天前' : dayDiff + ' 天后';

    box.innerHTML =
      '<aside class="day-side' + (isWeekend ? ' is-weekend' : '') + '">' +
      '<div class="ds-inner">' +
      /* v1.0.97：日期区从「四块竖排」改成「一块牌 + 两行」。
         原来星期胶囊 21px、年月 10.5px、日号 60px、净额一张独立卡，四块各占一行，
         290px 宽的栏里日号右边整片空着，看着空洞；竖着排还吃掉 210px 高度。
         现在左边一块「星期牌」撑满两行（56×62），右边上排年月 + 相对日、下排
         日号 + 当日净额。横向铺满，高度收到 70px 出头。 */
      '<div class="ds-hero">' +
      '<span class="ds-dow"><b>' + WEEK_CN[d.getDay()] + '</b><i>' + WEEK_EN[d.getDay()] + '</i></span>' +
      '<div class="ds-hero-main">' +
      '<div class="ds-hero-top">' +
      '<span class="ds-ym">' + d.getFullYear() + ' 年 ' + (d.getMonth() + 1) + ' 月</span>' +
      '<span class="ds-when' + (isToday ? ' is-today' : '') + '">' + whenText + '</span>' +
      '</div>' +
      '<div class="ds-hero-num">' +
      '<span class="ds-big"><b>' + d.getDate() + '</b><i>日</i></span>' +
      (expOnly
        ? '<span class="ds-net" style="--ds:' + (de ? p.expense : p.muted) + '">' +
          '<span>当日支出</span><b>' + fmtYuan(de) + '</b></span>'
        : '<span class="ds-net" style="--ds:' + (Math.abs(net) < .005 ? p.muted : net > 0 ? p.income : p.expense) + '">' +
          '<span>当日净额</span><b>' + (net >= 0 ? '+' : '−') + fmtYuan(Math.abs(net)).slice(1) + '</b></span>') +
      '</div>' +
      '</div>' +
      '</div>' +
      '<div class="ds-meta' + (expOnly ? ' is-exp-only' : '') + '"><div><span>支出</span><b class="c-expense">' + fmtYuan(de) + '</b></div>' +
      (expOnly ? '' : '<div><span>收入</span><b class="c-income">' + fmtYuan(di) + '</b></div>') +
      '<div><span>笔数</span><b>' + items.length + '</b></div></div>' +
      quickHTML +
      weightHTML +
      '</div>' +
      '</aside>' +
      '<div class="day-list' + (isToday ? ' is-today' : '') + '">' +
      '<div class="day-list-head">' +
      '<div><h3>当日明细' + (isToday ? '<span class="dl-today">今天</span>' : '') + '</h3><span>' + key + ' · 共 ' + items.length + ' 笔 · ' + order.length + ' 类</span></div>' +
      '<div class="dlh-sum"><span>支出 <b class="c-expense">' + fmtYuan(de) + '</b></span>' +
      (expOnly ? '' : '<span>收入 <b class="c-income">' + fmtYuan(di) + '</b></span>') + '</div>' +
      '</div>' +
      '<div class="day-cat-list">' + catRowsHTML + '</div>' +
      dayCompHTML(key) +
      dayNotesHTML(key) +
      '</div>' +
      '<div class="day-ins-col">' +
      '<div class="ins-title"><h3>今日统计</h3><span>五张小图，看今天处在什么位置</span></div>' +
      '<div class="day-insights" data-sig="' + esc(insSig) + '"' + (reuseIns ? ' data-static="1"' : '') + '>' +
      (reuseIns ? '' : dayInsightsHTML(p, key, items, de)) + '</div>' +
      '</div>';
    if (reuseIns) {
      var freshIns = box.querySelector('.day-ins-col .day-insights');
      if (freshIns && freshIns.parentNode) freshIns.parentNode.replaceChild(reuseIns, freshIns);
    } else {
      /* 只有真重绘才滚动，复用 DOM 时不重播 */
      animateInsights(box.querySelector('.day-insights'));
    }
    fillQuickCats();
    enableSegDrag($('qTypeSeg'));
    if (noteInline && noteInline.host === 'day') noteFocusInline(false);
    requestAnimationFrame(fitDaySide);
  }

  /* v1.16.2：把月小计口径同步回分段控件。
     自动跟随时状态是代码改的，滑块和 is-active 得手动搬一次；
     同时抹掉 bindSeg 记在 DOM 上的 __segLast，否则下一次点同一档会被当成没变化。 */
  function paintYmSumSeg() {
    var el = $('ymSumSeg');
    if (!el) return;
    var bs = [].slice.call(el.querySelectorAll('button[data-yms]'));
    var idx = 0;
    bs.forEach(function (b, k) {
      var on = b.getAttribute('data-yms') === state.ymSum;
      b.classList.toggle('is-active', on);
      if (on) idx = k;
    });
    el.dataset.active = String(idx);
    el.style.setProperty('--seg-n', String(bs.length || 1));
    el.style.setProperty('--seg-i', String(idx));
    el.__segLast = state.ymSum;
    el.__segDone = state.ymSum;
  }
  function renderYearBoard(p, board) {
    var box = $('calYearBoard');
    if (!box) return;
    var y = state.calMonth.year;
    /* v1.0.40：年历格子跟随当前分类色；「全部」保持原来的绿色 */
    var catKey = state.filters.category || 'all';
    var catHue = catKey === 'all' ? p.expense : (catKey === '收入' ? p.income : catColor(p, catKey));
    /* 一天里可能既有支出又有收入，所以两本账分开累计：
       支出染绿、收入染红，两样都有就把格子上下分色。
       早年版按筛选方向二选一，切到收入整张年历全空 —— 现在不分方向，各算各的。 */
    var de = {}, di = {}, monthDe = {}, monthDi = {}, peakE = 1, peakI = 1;
    board.forEach(function (r) {
      var inc = r.type === 'income';
      var day = inc ? di : de, mon = inc ? monthDi : monthDe;
      day[r.date] = round((day[r.date] || 0) + r.amount);
      mon[r.month] = round((mon[r.month] || 0) + r.amount);
      if (day[r.date] > (inc ? peakI : peakE)) { if (inc) peakI = day[r.date]; else peakE = day[r.date]; }
    });
    function alphaOf(v, peak) {
      var t = peak > 0 ? Math.min(1, v / peak) : 0;
      return v > 0 ? .16 + t * .74 : 0;
    }
    /* 重月：支出比「有支出月份的均值」高出 15% 以上才标。
       少于 3 个月有数据时样本太薄，一律不标 —— 一年只记了两个月，
       怎么算都有一半是重月，那这个标记就没有信息量了。 */
    /* v1.9.4：收支筛选为「收」而分类是「全部」时，账本里只有收入记录。
       原来只看 catKey，支出账空着 → 一个重月都标不出来，红底填不上。
       三个入口都算：分类=收入、收支=收入、或干脆只有收入账有数据。 */
    var incomeTint = catKey === '收入' || state.filters.type === 'income' ||
      (!Object.keys(monthDe).length && Object.keys(monthDi).length > 0);
    var heavyHue = incomeTint ? p.income : catHue;
    var heavyMonths = incomeTint ? monthDi : monthDe;
    /* v1.22.0：年历格子上给写过随笔的日子加一颗很淡的小圆点（不抢金额色块） */
    var noteDays = {};
    notesAll().forEach(function (n) { noteDays[n.date] = (noteDays[n.date] || 0) + 1; });
    var mList = [], mSum = 0;
    for (var mi = 1; mi <= 12; mi++) {
      if (heavyMonths[mi] > 0) { mList.push(heavyMonths[mi]); mSum += heavyMonths[mi]; }
    }
    var mAvg = mList.length >= 3 ? mSum / mList.length : 0;
    function heavyOf(m) {
      if (!mAvg) return 0;
      var v = heavyMonths[m] || 0;
      return v > mAvg * 1.15 ? v / mAvg : 0;
    }
    /* v1.16.2：收支筛选切到「收」时，支出账被筛空：月小计停在「支出」口径只会剩一排「—」。
       口径跟着筛选方向走；用户自己点过月小计（ymSumAuto=false）就不动他的选择。 */
    if (state.ymSumAuto !== false) {
      var autoMode = incomeTint ? 'income' : 'expense';
      if (state.ymSum !== autoMode) state.ymSum = autoMode;
      paintYmSumSeg();
    }
    /* v1.18.0 隐私：筛选到支出时，即使之前手动选过「收入 / 结余」口径，
       月小计也一律只按支出算，不让年历卡片露出收入或结余 */
    var ymMode = state.filters.type === 'expense' ? 'expense' : state.ymSum;
    var today = todayStr();
    var html = '';
    for (var m = 1; m <= 12; m++) {
      var first = new Date(y, m - 1, 1);
      var offset = (first.getDay() + 6) % 7;
      var days = new Date(y, m, 0).getDate();
      var cells = Math.ceil((offset + days) / 7) * 7;
      var grid = '';
      for (var i = 0; i < cells; i++) {
        var d = new Date(y, m - 1, 1 - offset + i);
        if (d.getMonth() !== m - 1) { grid += '<i class="ym-blank"></i>'; continue; }
        var key = dateKey(d);
        var e = de[key] || 0, inc = di[key] || 0;
        var ae = alphaOf(e, peakE), ai = alphaOf(inc, peakI);
        var pc = yearCellPaint(p, catHue, e, inc, ae, ai);
        var nd = noteDays[key] || 0;
        var tip = key + ' · 无记录';
        if (e || inc) tip = key + ' · ' + (e ? '支 ' + fmtBig(e) : '') + (e && inc ? ' · ' : '') + (inc ? '收 ' + fmtBig(inc) : '');
        if (nd) tip += ' · ' + nd + ' 篇随笔';
        tip += ' · 点开看月历';
        var cls = 'ym-day' + ((e || inc) ? ' has' : '') + (nd ? ' has-note' : '') + (key === today ? ' is-today' : '') +
          (inc ? ' is-in' : '') + (e ? ' is-out' : '');
        grid += '<button type="button" class="' + cls + '" data-date="' + key +
          '" data-e="' + e + '" data-i="' + inc +
          '" data-ae="' + ae.toFixed(3) + '" data-ai="' + ai.toFixed(3) + '"' +
          ' style="background:' + pc.bg + ';color:' + pc.ink +
          '" title="' + esc(tip) + '">' +
          (key === today ? '<i class="cal-beam cal-beam-strong" aria-hidden="true"></i>' : '') +
          d.getDate() + (nd ? '<i class="ym-note" aria-hidden="true"></i>' : '') + '</button>';
      }
      var mde = monthDe[m] || 0, mid = monthDi[m] || 0;
      /* v1.11.4 #14：月小计按口径切成支 / 收 / 结余，默认仍是支出 */
      var msum = '';
      if (ymMode === 'income') {
        if (mid) msum = '<i class="c-income">+' + fmtBig(mid).slice(1) + '</i>';
      } else if (ymMode === 'balance') {
        var bal = round(mid - mde);
        if (bal) msum = '<i class="' + (bal > 0 ? 'c-income' : 'c-expense') + '">' +
          (bal > 0 ? '+' : '−') + fmtBig(Math.abs(bal)).slice(1) + '</i>';
      } else {
        if (mde) msum = '<i class="c-expense">−' + fmtBig(mde).slice(1) + '</i>';
      }
      var hv = heavyOf(m);
      /* v1.9.3：重月色跟随筛选分类（格子底色早就是 catHue，标记却写死绿，
         筛「交通」时一整片绿底压在蓝格子上面，两套颜色语言打架）。
         「全部」时 catHue 就是 p.expense，视觉与从前完全一致。 */
      var heavyStyle = hv ? ' style="--heavy-ink:' + heavyHue +
        '" data-heavy-kind="' + (incomeTint ? 'income' : 'cat') + '"' : '';
      html += '<article class="ym' + (hv ? ' is-heavy' : '') + '"' + heavyStyle + '>' +
        '<button type="button" class="ym-head" data-month="' + m + '"' +
        (hv ? ' title="' + m + ' 月' + (incomeTint ? '收入' : '支出') +
          '比全年月均高 ' + Math.round((hv - 1) * 100) + '%"' : '') + '><b>' + m + '月</b>' +
        '<span class="ym-msum">' + (msum || '<i>—</i>') + '</span></button>' +
        '<div class="ym-week"><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>日</span></div>' +
        '<div class="ym-grid">' + grid + '</div></article>';
    }
    box.innerHTML = html;
  }

  /* ---------------- 空粒度提示（#19） ----------------
     月 / 周 / 年整段没有记录时，原来只剩一片空网格，什么也不说。
     天页早就有「本月累计 / 距月均预算 / 上次记账」三个数，这里补齐同一套口径：
     先给三个可比的数，再给一个「补一笔」的出口，空白页也能回答「我这阵子什么状态」。 */
  function monthExpOf(y, m) {
    var s = 0;
    allRecords().forEach(function (r) {
      if (r.type === 'income') return;
      if (r.year === y && r.month === m) s += r.amount;
    });
    return round(s);
  }
  function prevMonthsAvgExp(y, m, n) {
    /* 不含当月，往回数 n 个月，只把有支出的月份计入均值 */
    var sum = 0, cnt = 0, base = new Date(y, m - 1, 1);
    for (var i = 1; i <= n; i++) {
      var dd = new Date(base.getFullYear(), base.getMonth() - i, 1);
      var v = monthExpOf(dd.getFullYear(), dd.getMonth() + 1);
      if (v > 0) { sum += v; cnt++; }
    }
    return cnt ? round(sum / cnt) : 0;
  }
  function lastEntryGapText(expOnly) {
    var key = todayStr(), best = -1;
    allRecords().forEach(function (r) {
      if (expOnly && r.type === 'income') return;
      var dk = String(r.date || '');
      if (!dk || dk > key) return;
      var g = Math.round((new Date(key + 'T00:00:00') - new Date(dk + 'T00:00:00')) / 86400000);
      if (g >= 0 && (best < 0 || g < best)) best = g;
    });
    return best < 0 ? '还没记过' : best === 0 ? '今天' : best + ' 天前';
  }
  function calEmptyHint(scale) {
    var y = state.calMonth.year, m = state.calMonth.month;
    var title, items, gap = lastEntryGapText(state.filters.type === 'expense');
    if (scale === 'year') {
      var prevY = 0, sum = 0, cnt = 0;
      for (var i = 1; i <= 12; i++) {
        prevY += monthExpOf(y - 1, i);
        var cv = monthExpOf(y, i);
        if (cv > 0) { sum += cv; cnt++; }
      }
      title = y + ' 年还没有记录';
      items = [['去年全年', fmtBig(prevY)], ['今年月均', cnt ? fmtBig(round(sum / cnt)) : '—'], ['上次记账', gap]];
    } else if (scale === 'week') {
      var b = rangeBounds();
      var wy = b.from.getFullYear(), wm = b.from.getMonth() + 1;
      title = '这一周还没有记录';
      items = [[wm + ' 月累计', fmtBig(monthExpOf(wy, wm))],
               ['近 6 月月均', fmtBig(prevMonthsAvgExp(wy, wm, 6))],
               ['上次记账', gap]];
    } else {
      title = m + ' 月还没有记录';
      items = [['上月支出', fmtBig(monthExpOf(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1))],
               ['近 6 月月均', fmtBig(prevMonthsAvgExp(y, m, 6))],
               ['上次记账', gap]];
    }
    return '<span class="ceh-title">' + esc(title) + '</span>' +
      '<div class="ceh-stats">' + items.map(function (it) {
        return '<span><b>' + it[1] + '</b><i>' + it[0] + '</i></span>';
      }).join('') + '</div>' +
      '<button type="button" class="btn btn-ghost ceh-btn" data-add="' + todayStr() + '">补一笔</button>';
  }

  function renderBoard() {
    var y = state.calMonth.year, m = state.calMonth.month;
    var ysb = $('ymSumBar');
    var expOnly = state.filters.type === 'expense';
    /* 筛选到支出时年历的月小计口径只剩支出，整条口径切换条一起收起 */
    if (ysb) ysb.hidden = state.scale !== 'year' || expOnly;
    var scopeAll = rangeRecords();
    /* v1.18.0 隐私：筛选到「支」时，笔数 / 空态判断也只算支出，不暴露还有多少笔收入 */
    if (expOnly) scopeAll = scopeAll.filter(function (r) { return r.type !== 'income'; });
    var board = boardRecords();
    var p = palette();

    var exp = 0, inc = 0;
    scopeAll.forEach(function (r) { if (r.type === 'income') inc += r.amount; else exp += r.amount; });
    exp = round(exp); inc = round(inc);

    var t = calTitleParts();
    if ($('calTitleText')) $('calTitleText').textContent = t.main;
    /* 笔数用定宽槽位显示：文本长度一律压到 "24 笔" / "8/24 笔" 两种形态，
       写多长都不会把后面的粒度控件挤走 */
    var cntAll = scopeAll.length, cntShow = board.length;
    if ($('calSub')) {
      $('calSub').textContent = cntShow === cntAll ? cntAll + ' 笔' : cntShow + '/' + cntAll + ' 笔';
      $('calSub').title = t.sub + ' · 共 ' + cntAll + ' 笔' + (cntShow === cntAll ? '' : '，筛选后 ' + cntShow + ' 笔');
    }
    if ($('mbExpense')) $('mbExpense').textContent = fmtBig(exp);
    if ($('mbIncome')) $('mbIncome').textContent = fmtBig(inc);
    if ($('mbBalance')) $('mbBalance').textContent = fmtBig(inc - exp);
    cmpYear = y;

    var scale = state.scale;
    /* 记在 body 上给纯 CSS 用：天页有内嵌表单，手机端就把悬浮的「记一笔」藏掉，
       免得它压在金额输入框和保存按钮上 */
    document.body.setAttribute('data-cal-scale', scale);
    if ($('calGrid')) $('calGrid').hidden = scale !== 'month';
    if ($('calWeekGrid')) $('calWeekGrid').hidden = scale !== 'week';
    if ($('calDayBoard')) $('calDayBoard').hidden = scale !== 'day';
    if ($('calYearBoard')) $('calYearBoard').hidden = scale !== 'year';
    if ($('calWeekHead')) $('calWeekHead').hidden = scale !== 'month';

    if (scale === 'month') renderMonthBoard(p, board);
    else if (scale === 'week') renderWeekBoard(p, board);
    else if (scale === 'day') renderDayBoard(p, board);
    else renderYearBoard(p, board);

    renderDueStrip();
    if ($('boardEmpty')) $('boardEmpty').hidden = board.length !== 0 || scale === 'day';
    /* 整段没有任何记录（不是被筛掉的）才给「空粒度提示」；
       同时把 boardEmpty 让出去，避免两条空态上下叠在一起 */
    var hint = $('calEmptyHint');
    var emptyPeriod = scale !== 'day' && scopeAll.length === 0;
    if (hint) {
      hint.innerHTML = emptyPeriod ? calEmptyHint(scale) : '';
      hint.hidden = !emptyPeriod;
    }
    if (emptyPeriod && $('boardEmpty')) $('boardEmpty').hidden = true;
    renderCatBar(p);
  }

  function calTitleParts() {
    var b = rangeBounds();
    if (state.scale === 'month') {
      return { main: state.calMonth.year + '年 ' + state.calMonth.month + '月', sub: '整月视图' };
    }
    if (state.scale === 'year') {
      return { main: state.calMonth.year + '年', sub: '全年总览' };
    }
    if (state.scale === 'week') {
      var f = b.from, t = b.to;
      var sameM = f.getMonth() === t.getMonth();
      var main = sameM
        ? (f.getMonth() + 1) + '月 ' + f.getDate() + ' — ' + t.getDate() + '日'
        : (f.getMonth() + 1) + '月' + f.getDate() + '日 — ' + (t.getMonth() + 1) + '月' + t.getDate() + '日';
      var wk = Math.ceil(((f - new Date(f.getFullYear(), 0, 1)) / 86400000 + new Date(f.getFullYear(), 0, 1).getDay() + 1) / 7);
      return { main: main, sub: f.getFullYear() + '年 第 ' + wk + ' 周' };
    }
    var d = anchorDate();
    return { main: d.getFullYear() + '年 ' + (d.getMonth() + 1) + '月 ' + d.getDate() + '日', sub: WEEK_CN[d.getDay()] };
  }

  function renderAll() {
    renderKpis();
    renderBoard();
    if (state.view === 'notes') renderNotes();
    renderCharts(state.view);
  }

  /* ================= 随笔 =================
     v1.23.0：每日随笔改用 Markdown 纯文本（md）存储，渲染时先转义再解析，不落富 HTML；
     记录不再弹窗：点正文直接内联输入，点别处自动收起并保存，未输入时显示渲染效果。
     数据放在 state.store.notes，跟着账本整份云同步，不新增任何网络接口。 */
  var NOTE_IMG_MAX = 200000;        /* 单张图压缩后的 dataURL 字符上限（约 150KB 二进制） */
  /* 全部随笔 JSON 的 UTF-8 字节上限：state.json 要留在 GitHub Contents API
     的 1MB 读取上限之内（超过 1MB 会读不回来），也给本机离线副本留余量 */
  var NOTES_TOTAL_MAX = 900 * 1024;
  var NOTE_MD_MAX = 500000;         /* 单篇 Markdown 字符上限 */
  var noteInline = null;            /* 正在内联编辑：{host:'day'|'side', id, date, isNew, draft, original, selStart, selEnd} */
  var noteBlurTimer = 0;
  var notePending = 0;              /* 正在压缩/插入的图片数，期间延迟失焦提交 */

  function notesAll() {
    return (state.store && Array.isArray(state.store.notes)) ? state.store.notes : [];
  }
  function noteById(id) {
    var all = notesAll();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }
  function noteSortList(list) {
    return list.slice().sort(function (a, b) {
      return (a.created || 0) - (b.created || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
  }
  function notesForDate(dk) {
    return noteSortList(notesAll().filter(function (n) { return n.date === dk; }));
  }
  function notesByDate() {
    var map = {};
    notesAll().forEach(function (n) {
      if (!map[n.date]) map[n.date] = [];
      map[n.date].push(n);
    });
    Object.keys(map).forEach(function (k) { map[k] = noteSortList(map[k]); });
    return map;
  }

  /* ---- Markdown：只产出白名单标签；先转义再解析，链接只收 http(s)/mailto，
          图片只收内嵌 data:image 或 http(s) ---- */
  function noteSafeHref(href) {
    var h = String(href || '').trim();
    if (/^(https?:|mailto:)/i.test(h)) return h;
    if (/^www\./i.test(h)) return 'https://' + h;
    return '';
  }
  function noteSafeImg(src) {
    var s = String(src || '').trim();
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
    if (/^https?:\/\/[^\s"'<>]+$/i.test(s)) return s;
    return '';
  }
  function noteMdInline(src) {
    var s = String(src || ''), out = '', i = 0, n = s.length;
    while (i < n) {
      var c = s.charAt(i);
      if (c === '\\' && i + 1 < n && /[\\`*_{}\[\]()#+\-.!~>|]/.test(s.charAt(i + 1))) {
        out += esc(s.charAt(i + 1)); i += 2; continue;
      }
      if (c === '`') {
        var tick = s.indexOf('`', i + 1);
        if (tick > i) { out += '<code>' + esc(s.slice(i + 1, tick)) + '</code>'; i = tick + 1; continue; }
      }
      if (c === '!' && s.charAt(i + 1) === '[') {
        var im = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/.exec(s.slice(i));
        if (im) {
          var isrc = noteSafeImg(im[2]);
          if (isrc) out += '<img src="' + esc(isrc) + '" alt="' + esc(im[1] || '') + '" loading="lazy">';
          i += im[0].length; continue;
        }
      }
      if (c === '[') {
        var lm = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/.exec(s.slice(i));
        if (lm) {
          var href = noteSafeHref(lm[2]);
          if (href) {
            out += '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + noteMdInline(lm[1]) + '</a>';
            i += lm[0].length; continue;
          }
        }
      }
      if ((c === '*' && s.charAt(i + 1) === '*') || (c === '_' && s.charAt(i + 1) === '_')) {
        var dl = c + c, jb = s.indexOf(dl, i + 2);
        if (jb > i + 2) { out += '<strong>' + noteMdInline(s.slice(i + 2, jb)) + '</strong>'; i = jb + 2; continue; }
      }
      if (c === '~' && s.charAt(i + 1) === '~') {
        var js = s.indexOf('~~', i + 2);
        if (js > i + 2) { out += '<s>' + noteMdInline(s.slice(i + 2, js)) + '</s>'; i = js + 2; continue; }
      }
      if (c === '*' || (c === '_' && !/[A-Za-z0-9]/.test(s.charAt(i - 1) || ''))) {
        var ji = s.indexOf(c, i + 1);
        if (ji > i + 1 && s.charAt(i + 1) !== ' ' && s.charAt(ji - 1) !== ' ') {
          out += '<em>' + noteMdInline(s.slice(i + 1, ji)) + '</em>'; i = ji + 1; continue;
        }
      }
      if ((c === 'h' || c === 'H') && (i === 0 || /[\s(（:：]/.test(s.charAt(i - 1))) && /^https?:\/\//i.test(s.slice(i))) {
        var um = /^https?:\/\/[^\s<>"'）】》]+/i.exec(s.slice(i));
        if (um) {
          var url = um[0].replace(/[),.;!?，。；！？]+$/, '');
          out += '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(url) + '</a>';
          i += url.length; continue;
        }
      }
      if (c === '\n') { out += '<br>'; i++; continue; }
      var plain = /^[^\\`!\[*_~hH\n]+/.exec(s.slice(i));
      if (plain) { out += esc(plain[0]); i += plain[0].length; continue; }
      out += esc(c); i++;
    }
    return out;
  }
  function noteMdToHtml(md) {
    var src = String(md == null ? '' : md).replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    var lines = src.split('\n'), out = [], i = 0, m;
    function isBlockStart(ln) {
      return /^\s{0,3}(#{1,4}\s|>\s?|```|[-*+]\s+|\d+[.)]\s+)/.test(ln) ||
        /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(ln);
    }
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }
      if (/^\s{0,3}```/.test(line)) {
        var buf = []; i++;
        while (i < lines.length && !/^\s{0,3}```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
        if (i < lines.length) i++;
        out.push('<pre><code>' + esc(buf.join('\n')) + '</code></pre>');
        continue;
      }
      m = /^\s{0,3}(#{1,4})\s+(.*)$/.exec(line);
      if (m) {
        var lvl = m[1].length <= 2 ? 'h3' : 'h4';
        out.push('<' + lvl + '>' + noteMdInline(m[2].replace(/\s+#+\s*$/, '')) + '</' + lvl + '>');
        i++; continue;
      }
      if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (/^\s{0,3}>\s?/.test(line)) {
        var q = [];
        while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) { q.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
        out.push('<blockquote>' + noteMdToHtml(q.join('\n')) + '</blockquote>');
        continue;
      }
      if (/^\s{0,3}[-*+]\s+/.test(line)) {
        var ul = [];
        while (i < lines.length && /^\s{0,3}[-*+]\s+/.test(lines[i])) {
          var ui = lines[i].replace(/^\s{0,3}[-*+]\s+/, ''); i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !isBlockStart(lines[i])) { ui += '\n' + lines[i].replace(/^\s+/, ''); i++; }
          ul.push('<li>' + noteMdInline(ui) + '</li>');
        }
        out.push('<ul>' + ul.join('') + '</ul>');
        continue;
      }
      if (/^\s{0,3}\d+[.)]\s+/.test(line)) {
        var ol = [];
        while (i < lines.length && /^\s{0,3}\d+[.)]\s+/.test(lines[i])) {
          var oi = lines[i].replace(/^\s{0,3}\d+[.)]\s+/, ''); i++;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !isBlockStart(lines[i])) { oi += '\n' + lines[i].replace(/^\s+/, ''); i++; }
          ol.push('<li>' + noteMdInline(oi) + '</li>');
        }
        out.push('<ol>' + ol.join('') + '</ol>');
        continue;
      }
      var para = [line]; i++;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) { para.push(lines[i]); i++; }
      out.push('<p>' + noteMdInline(para.join('\n')) + '</p>');
    }
    return out.join('');
  }
  /* 去掉 Markdown 记号后的纯文本：日历格摘要 / 搜索摘要用 */
  function noteMdText(md) {
    return String(md || '')
      .replace(/```[\s\S]*?```/g, function (m) { return ' ' + m.replace(/```/g, ' ') + ' '; })
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, function (m, alt) { return ' ' + (alt || '图片') + ' '; })
      .replace(/\[([^\]]+)\]\([^)]*\)/g, ' $1 ')
      .replace(/^\s{0,3}(#{1,4}|>|[-*+]|\d+[.)])\s+/gm, '')
      .replace(/[`*_~]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  /* 检索用文本：保留链接地址，方便搜网址 */
  function noteMdSearchText(md) {
    return String(md || '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, function (m, alt) { return ' ' + (alt || '') + ' '; })
      .replace(/```[\s\S]*?```/g, function (m) { return ' ' + m.replace(/```/g, ' ') + ' '; })
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, ' $1 $2 ')
      .replace(/[#>*_`~]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function noteImgInfo(md) {
    var s = String(md || ''), re = /!\[[^\]]*\]\(([^)\s]+)\)/g, m, first = '', count = 0;
    while ((m = re.exec(s))) {
      var src = noteSafeImg(m[1]);
      if (!src) continue;
      count++;
      if (!first) first = src;
    }
    return { first: first, count: count };
  }

  /* 旧版 v1.22.0 存的是富 HTML：读进来时转成 Markdown，之后统一存 md */
  function noteHtmlToMd(html) {
    var tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    var lines = [];
    function inline(n) {
      if (n.nodeType === 3) return String(n.nodeValue || '').replace(/\u00a0/g, ' ');
      if (n.nodeType !== 1) return '';
      var t = n.tagName, inner = '';
      for (var c = n.firstChild; c; c = c.nextSibling) inner += inline(c);
      if (t === 'BR') return '\n';
      if (t === 'IMG') {
        var s = n.getAttribute('src') || '';
        return s ? '![' + (n.getAttribute('alt') || '图片') + '](' + s + ')' : '';
      }
      if (t === 'STRONG' || t === 'B') return inner.trim() ? '**' + inner + '**' : inner;
      if (t === 'EM' || t === 'I') return inner.trim() ? '*' + inner + '*' : inner;
      if (t === 'U') return inner;
      if (t === 'S' || t === 'STRIKE' || t === 'DEL') return inner.trim() ? '~~' + inner + '~~' : inner;
      if (t === 'CODE') return inner ? '`' + inner + '`' : '';
      if (t === 'A') {
        var h = n.getAttribute('href') || '';
        return inner ? '[' + inner + '](' + h + ')' : inner;
      }
      return inner;
    }
    function walkTop(el, prefix) {
      for (var c = el.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) {
          var tv = String(c.nodeValue || '').replace(/\u00a0/g, ' ').trim();
          if (tv) lines.push((prefix || '') + tv);
          continue;
        }
        if (c.nodeType !== 1) continue;
        var t = c.tagName;
        if (t === 'UL' || t === 'OL') {
          var idx = 0;
          for (var li = c.firstChild; li; li = li.nextSibling) {
            if (li.nodeType !== 1 || li.tagName !== 'LI') continue;
            idx++;
            var mark = t === 'OL' ? (idx + '. ') : '- ';
            var lt = inline(li).trim();
            lt.split('\n').forEach(function (ln, k) { lines.push((prefix || '') + (k ? '  ' : mark) + ln); });
          }
        } else if (t === 'BLOCKQUOTE') {
          var before = lines.length;
          walkTop(c, (prefix || '') + '> ');
          if (lines.length === before) lines.push((prefix || '') + '>');
        } else if (t === 'H3' || t === 'H4') {
          lines.push((prefix || '') + '### ' + inline(c).replace(/\n/g, ' ').trim());
        } else if (t === 'PRE') {
          var code = String(c.textContent || '').replace(/\u00a0/g, ' ');
          lines.push((prefix || '') + '```');
          code.split('\n').forEach(function (ln) { lines.push(ln); });
          lines.push('```');
        } else if (t === 'DIV' || t === 'P') {
          var hadBlock = false;
          for (var k = c.firstChild; k; k = k.nextSibling) {
            if (k.nodeType === 1 && /^(DIV|P|UL|OL|BLOCKQUOTE|H3|H4|PRE)$/.test(k.tagName)) hadBlock = true;
          }
          if (hadBlock) walkTop(c, prefix);
          else {
            inline(c).split('\n').forEach(function (ln) { lines.push((prefix || '') + ln); });
          }
        } else {
          inline(c).split('\n').forEach(function (ln) { lines.push((prefix || '') + ln); });
        }
      }
    }
    walkTop(tpl.content, '');
    return lines.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function cleanNotes(a) {
    if (!Array.isArray(a)) return [];
    var out = [], seen = {};
    for (var i = 0; i < a.length && out.length < 4000; i++) {
      var n = a[i];
      if (!n || typeof n !== 'object') continue;
      var date = String(n.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      var id = String(n.id || '').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 48);
      if (!id) id = 'n' + String(i);
      if (seen[id]) continue;
      seen[id] = 1;
      var md;
      if (typeof n.md === 'string' && n.md) md = n.md;
      else if (n.html) md = noteHtmlToMd(n.html);
      else md = String(n.md || n.text || '');
      md = md.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
      if (md.length > NOTE_MD_MAX) md = md.slice(0, NOTE_MD_MAX);
      if (!md.trim()) continue;
      out.push({
        id: id, date: date, md: md,
        created: Number(n.created) || 0, updated: Number(n.updated) || 0
      });
    }
    return out;
  }
  function noteDateParts(dk) {
    var y = Number(dk.slice(0, 4)), m = Number(dk.slice(5, 7)), d = Number(dk.slice(8, 10));
    return { y: y, m: m, d: d, date: new Date(y, m - 1, d) };
  }
  function noteDateLabel(dk) {
    var p = noteDateParts(dk);
    return p.m + '月' + p.d + '日 ' + WEEK_CN[p.date.getDay()];
  }
  function noteDateAlt(dk) {
    var p = noteDateParts(dk), lun = null, holi = '';
    try { lun = lunarOf(p.date); } catch (e) {}
    try { holi = holiNameOf(dk); } catch (e2) {}
    return p.y + '年' + p.m + '月' + p.d + '日 ' + (holi || (lun ? lun.text : ''));
  }
  function noteTimeText(n) {
    var tm = n && n.created ? new Date(n.created) : null;
    var t = tm && !isNaN(tm.getTime()) ? pad2(tm.getHours()) + ':' + pad2(tm.getMinutes()) : '';
    return (t || '随笔') + (n && n.updated && n.created && n.updated - n.created > 60000 ? ' · 已编辑' : '');
  }
  function noteSearchTokens(q) {
    return String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  }
  function highlightNoteText(text, toks) {
    var str = String(text || '');
    if (!toks || !toks.length) return esc(str);
    var re = new RegExp(toks.map(function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, function (ch) { return '\\' + ch; }); }).sort(function (a, b) { return b.length - a.length; }).join('|'), 'gi');
    var out = '', last = 0, m;
    while ((m = re.exec(str))) {
      if (!m[0]) { re.lastIndex++; continue; }
      if (m.index > last) out += esc(str.slice(last, m.index));
      out += '<mark>' + esc(m[0]) + '</mark>';
      last = m.index + m[0].length;
    }
    if (last < str.length) out += esc(str.slice(last));
    return out;
  }
  function noteSnippet(text, toks) {
    var str = String(text || '').replace(/\s+/g, ' ').trim();
    if (!str) return '（只有图片）';
    var low = str.toLowerCase(), idx = -1;
    for (var i = 0; i < toks.length; i++) {
      var p = low.indexOf(toks[i]);
      if (p >= 0 && (idx < 0 || p < idx)) idx = p;
    }
    if (idx < 0) idx = 0;
    var start = Math.max(0, idx - 26);
    var end = Math.min(str.length, start + 96);
    return (start > 0 ? '…' : '') + str.slice(start, end) + (end < str.length ? '…' : '');
  }

  /* ---- 搜索页（随笔页的结果列表） ---- */
  function renderNotesSearch(toks, q) {
    var box = $('ntResults');
    if (!box) return;
    var hits = [];
    notesAll().forEach(function (n) {
      var blob = (noteMdSearchText(n.md) + ' ' + n.date + ' ' + noteDateAlt(n.date)).toLowerCase();
      for (var i = 0; i < toks.length; i++) if (blob.indexOf(toks[i]) === -1) return;
      hits.push(n);
    });
    hits.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.created || 0) - (a.created || 0);
    });
    var html = '<div class="nt-res-head"><h3>搜索「' + esc(q) + '」 · ' + hits.length + ' 篇随笔</h3>' +
      '<button type="button" class="nt-clear" id="ntClearSearch">清除搜索</button></div>';
    if (!hits.length) {
      html += '<div class="nt-empty"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="11" cy="11" r="6.5" stroke="currentColor" stroke-width="1.6"/><path d="m16 16 4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg><span>没有找到包含「' + esc(q) + '」的随笔</span></div>';
    } else {
      html += '<div class="nt-res-list">';
      hits.slice(0, 200).forEach(function (n) {
        var snip = noteSnippet(noteMdSearchText(n.md), toks);
        var info = noteImgInfo(n.md);
        html += '<button type="button" class="nt-res-item" data-nt-jump="' + esc(n.date) + '">' +
          (info.first ? '<img class="nt-res-thumb" src="' + esc(info.first) + '" alt="">' : '') +
          '<span class="nt-res-main"><span class="nt-res-date">' + esc(noteDateLabel(n.date)) + '</span>' +
          '<span class="nt-res-snip">' + highlightNoteText(snip, toks) + '</span>' +
          (info.count ? '<span class="nt-res-meta">含 ' + info.count + ' 张图片</span>' : '') +
          '</span></button>';
      });
      html += '</div>';
    }
    box.innerHTML = html;
  }

  /* ---- 天页（日历·当日明细）内联随笔：同期对比下方，点击直接写 ---- */
  function dayNotesHTML(key) {
    var list = notesForDate(key);
    var editingNew = !!(noteInline && noteInline.host === 'day' && noteInline.isNew && noteInline.date === key);
    var html = '<div class="day-notes" id="dayNotes" data-notes-date="' + key + '">' +
      '<div class="dn-head">' +
      '<div class="dn-title"><h4>随笔</h4><span>Markdown · 点击正文即可编辑，点别处自动保存</span></div>' +
      '<button type="button" class="dn-add" data-note-new="' + key + '">＋ 写随笔</button>' +
      '</div>' +
      '<div class="ni-tools dn-tools" role="toolbar" aria-label="Markdown 格式">' + noteToolsButtons() + '</div>';
    if (!list.length && !editingNew) {
      html += '<button type="button" class="dn-empty" data-note-new="' + key + '">' +
        '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 19l1-4.2L16.2 4.6a1.8 1.8 0 0 1 2.6 0l.6.6a1.8 1.8 0 0 1 0 2.6L9.2 18 5 19Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M14.8 6l3.2 3.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
        '<span>这一天还没写随笔 · 点击这里直接写</span></button>';
    } else {
      html += '<div class="dn-list">';
      if (editingNew) html += noteInlineHTML('day');
      list.forEach(function (n) {
        var editing = noteInline && noteInline.host === 'day' && !noteInline.isNew && noteInline.id === n.id;
        if (editing) { html += noteInlineHTML('day'); return; }
        html += '<article class="dn-item" data-note-id="' + esc(n.id) + '">' +
          '<div class="dn-item-head"><span class="dn-time">' + esc(noteTimeText(n)) + '</span>' +
          '<span class="nt-acts"><button type="button" class="nt-act is-del" data-note-del="' + esc(n.id) + '">删除</button></span></div>' +
          '<div class="nt-body md-edit" data-note-edit="' + esc(n.id) + '" tabindex="0" role="button" title="点击编辑">' + noteMdToHtml(n.md) + '</div></article>';
      });
      html += '</div>';
    }
    html += '<div class="ni-foot dn-foot"><span>Esc 取消 · Ctrl/⌘+Enter 完成</span><span class="ni-status" data-ni-status></span></div>';
    html += '</div>';
    return html;
  }

  /* ---- 随笔页：右侧当日列表（正文点击即内联编辑） ---- */
  function renderNoteSide(byDate, today) {
    var side = $('ntSide');
    if (!side) return;
    var dk = state.notesDay || today;
    var p = noteDateParts(dk);
    var list = byDate[dk] || [];
    var lun = null, holi = '';
    try { lun = lunarOf(p.date); } catch (e) {}
    try { holi = holiNameOf(dk); } catch (e2) {}
    var editingNew = !!(noteInline && noteInline.host === 'side' && noteInline.isNew && noteInline.date === dk);
    var sub = [p.y + '年', WEEK_CN[p.date.getDay()], holi || (lun ? lun.text : '')].filter(Boolean).join(' · ');
    var html = '<div class="nt-side-head"><div><h3>' + p.m + '月' + p.d + '日</h3><p>' + esc(sub) +
      ' · ' + (list.length ? list.length + ' 篇随笔 · 点击正文编辑' : '还没有随笔') + '</p></div>' +
      '<button type="button" class="btn btn-ghost nt-side-add" data-note-new="' + dk + '">＋ 写一篇</button></div>';
    if (!list.length && !editingNew) {
      html += '<div class="nt-empty">' +
        '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 19l1-4.2L16.2 4.6a1.8 1.8 0 0 1 2.6 0l.6.6a1.8 1.8 0 0 1 0 2.6L9.2 18 5 19Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M14.8 6l3.2 3.2" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
        '<span>这一天还没写点什么 · 支持 Markdown</span>' +
        '<button type="button" class="btn btn-primary nt-empty-add" data-note-new="' + dk + '">写第一篇</button></div>';
    } else {
      html += '<div class="nt-list' + (noteInline && noteInline.host === 'side' ? ' is-editing' : '') + '">';
      if (editingNew) html += noteInlineHTML('side');
      list.forEach(function (n) {
        var editing = noteInline && noteInline.host === 'side' && !noteInline.isNew && noteInline.id === n.id;
        if (editing) { html += noteInlineHTML('side'); return; }
        html += '<article class="nt-card" data-note-id="' + esc(n.id) + '">' +
          '<div class="nt-card-head"><span class="nt-time">' + esc(noteTimeText(n)) + '</span>' +
          '<span class="nt-acts"><button type="button" class="nt-act is-del" data-note-del="' + esc(n.id) + '">删除</button></span></div>' +
          '<div class="nt-body md-edit" data-note-edit="' + esc(n.id) + '" tabindex="0" role="button" title="点击编辑">' + noteMdToHtml(n.md) + '</div></article>';
      });
      html += '</div>';
    }
    side.innerHTML = html;
    if (noteInline && noteInline.host === 'side') noteFocusInline(false);
  }

  /* ---- 随笔页：月历 ---- */
  function renderNotes() {
    var grid = $('ntGrid'), layout = $('ntLayout'), resBox = $('ntResults');
    if (!grid) return;
    var cal = state.notesCal || (state.notesCal = { year: new Date().getFullYear(), month: new Date().getMonth() + 1 });
    var all = notesAll(), byDate = notesByDate();
    if ($('ntTitle')) $('ntTitle').textContent = cal.year + '年 ' + cal.month + '月';
    var ym = cal.year + '-' + pad2(cal.month), today = todayStr();
    if (!state.notesDay || !/^\d{4}-\d{2}-\d{2}$/.test(state.notesDay)) state.notesDay = today;
    var mNotes = 0, mDays = 0;
    Object.keys(byDate).forEach(function (k) {
      if (k.slice(0, 7) === ym) { mNotes += byDate[k].length; mDays++; }
    });
    if ($('ntStats')) {
      $('ntStats').textContent = '当月 ' + mNotes + ' 篇 · ' + mDays + ' 天 ｜ 累计 ' + all.length + ' 篇 · ' + Object.keys(byDate).length + ' 天';
    }
    var q = String(state.notesQuery || '').trim();
    var toks = noteSearchTokens(q);
    if (toks.length) {
      if (layout) layout.hidden = true;
      if (resBox) resBox.hidden = false;
      renderNotesSearch(toks, q);
      return;
    }
    if (layout) layout.hidden = false;
    if (resBox) { resBox.hidden = true; resBox.innerHTML = ''; }

    var first = new Date(cal.year, cal.month - 1, 1);
    var offset = (first.getDay() + 6) % 7;
    var days = new Date(cal.year, cal.month, 0).getDate();
    var cells = Math.ceil((offset + days) / 7) * 7;
    var html = '';
    for (var i = 0; i < cells; i++) {
      var dnum = i - offset + 1;
      if (dnum < 1 || dnum > days) { html += '<i class="nt-blank" aria-hidden="true"></i>'; continue; }
      var d = new Date(cal.year, cal.month - 1, dnum);
      var dk = dateKey(d);
      var list = byDate[dk] || [];
      var has = list.length > 0;
      var cls = 'nt-cell' + (has ? ' has-note' : '') + (dk === today ? ' is-today' : '') + (dk === state.notesDay ? ' is-sel' : '');
      var lun = null, holi = '', makeup = false;
      try { lun = lunarOf(d); } catch (e) {}
      try { holi = holiNameOf(dk); } catch (e2) {}
      try { makeup = isMakeupWork(dk); } catch (e3) {}
      var sub = makeup ? '班' : (holi || (lun ? lun.text : ''));
      var prev = '', pics = '';
      if (has) {
        var t0 = noteMdText(list[0].md);
        var totalImgs = 0, firstImg = '';
        list.forEach(function (n) {
          var inf = noteImgInfo(n.md);
          totalImgs += inf.count;
          if (!firstImg && inf.first) firstImg = inf.first;
        });
        if (!t0) t0 = totalImgs ? '[图片]' : '';
        if (t0.length > 46) t0 = t0.slice(0, 46) + '…';
        prev = '<span class="nt-prev">' + esc(t0) + '</span>';
        pics = '<span class="nt-pics">' + (firstImg ? '<img src="' + esc(firstImg) + '" alt="">' : '') +
          (totalImgs ? '<span>' + totalImgs + ' 张图</span>' : '') + '</span>';
      }
      html += '<button type="button" class="' + cls + '" data-nt-date="' + dk + '" aria-label="' + esc(noteDateLabel(dk) + (has ? '，' + list.length + ' 篇随笔' : '，暂无随笔')) + '">' +
        '<span class="nt-top"><b class="nt-dnum">' + dnum + '</b><i class="nt-lunar' + (makeup || holi ? ' is-fest' : '') + '">' + esc(sub) + '</i>' +
        (has ? '<span class="nt-cnt">' + list.length + ' 篇</span>' : '') + '</span>' +
        (has ? prev + pics : '') + '</button>';
    }
    grid.innerHTML = html;
    renderNoteSide(byDate, today);
  }
  function notesShiftMonth(dir) {
    if (noteInline) noteCommitInline({ quiet: true });
    var cal = state.notesCal || (state.notesCal = { year: new Date().getFullYear(), month: new Date().getMonth() + 1 });
    var d = new Date(cal.year, cal.month - 1 + dir, 1);
    cal.year = d.getFullYear(); cal.month = d.getMonth() + 1;
    var ym = cal.year + '-' + pad2(cal.month), today = todayStr();
    state.notesDay = today.slice(0, 7) === ym ? today : ym + '-01';
    renderNotes();
  }
  function notesGoToday() {
    if (noteInline) noteCommitInline({ quiet: true });
    var d = new Date();
    state.notesCal = { year: d.getFullYear(), month: d.getMonth() + 1 };
    state.notesDay = todayStr();
    renderNotes();
  }

  /* ---- 内联 Markdown 编辑器（不弹窗；点别处自动收起并保存） ---- */
  function noteToolsButtons() {
    return '<button type="button" data-ni="bold" title="加粗 **文字**">B</button>' +
      '<button type="button" data-ni="italic" title="斜体 *文字*"><i>I</i></button>' +
      '<button type="button" data-ni="strike" title="删除线 ~~文字~~"><s>S</s></button>' +
      '<span class="ni-vr" aria-hidden="true"></span>' +
      '<button type="button" data-ni="heading" title="标题 ###">H</button>' +
      '<button type="button" data-ni="list" title="无序列表 - ">• 列表</button>' +
      '<button type="button" data-ni="olist" title="有序列表 1. ">1. 序号</button>' +
      '<button type="button" data-ni="quote" title="引用 > ">&gt; 引用</button>' +
      '<span class="ni-vr" aria-hidden="true"></span>' +
      '<button type="button" data-ni="hr" title="分割线 ---">— 分割</button>' +
      '<button type="button" data-ni="code" title="行内代码 `代码`">&lt;/&gt;</button>' +
      '<button type="button" data-ni="codeblock" title="代码块 ```">代码块</button>' +
      '<span class="ni-vr" aria-hidden="true"></span>' +
      '<button type="button" data-ni="link" title="插入链接">链接</button>' +
      '<button type="button" data-ni="image" title="插入图片">图片</button>';
  }
  function noteInlineHTML(host) {
    var cur = noteInline;
    if (!cur) return '';
    var ta = '<textarea class="ni-ta" data-ni-ta rows="4" spellcheck="false" aria-label="随笔内容（Markdown）" placeholder="随手记点什么…支持 Markdown：**加粗**、*斜体*、~~删除线~~、标题、- 列表、1. 序号、&gt; 引用、--- 分割线、`代码`、[链接](https://…)；可直接粘贴或拖入图片">' + esc(cur.draft || '') + '</textarea>';
    /* 天页的工具条 / 头 / 脚常驻在 .day-notes 上，编辑时保留同样的 .dn-item-head，
       只把正文换成输入框，输入框上沿与渲染正文严格对齐、不跳位 */
    if (host === 'day') {
      var old = cur.isNew ? null : noteById(cur.id);
      var headHTML = '<div class="dn-item-head"><span class="dn-time">' +
        esc(cur.isNew ? (noteDateLabel(cur.date) + ' · 新随笔') : (noteTimeText(old) || '随笔')) + '</span>' +
        (cur.isNew ? '' : '<span class="nt-acts"><button type="button" class="nt-act is-del" data-note-del="' + esc(cur.id) + '">删除</button></span>') +
        '</div>';
      return '<article class="dn-item is-editing" data-note-id="' + esc(cur.id) + '">' + headHTML +
        '<div class="note-inline is-bare" data-note-inline="1" data-inline-host="day">' + ta + '</div></article>';
    }
    var headLbl = cur.isNew ? ('新随笔 · ' + noteDateLabel(cur.date)) : (noteDateLabel(cur.date) + ' · 编辑中');
    return '<div class="note-inline" data-note-inline="1" data-inline-host="' + esc(host || cur.host) + '">' +
      '<div class="ni-head"><b>' + esc(headLbl) + '</b><span>Markdown · 点别处自动保存</span></div>' +
      '<div class="ni-tools" role="toolbar" aria-label="Markdown 格式">' + noteToolsButtons() + '</div>' +
      ta +
      '<div class="ni-foot"><span>Esc 取消 · Ctrl/⌘+Enter 完成</span><span class="ni-status" data-ni-status></span></div>' +
      '</div>';
  }
  function noteAutoGrow(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    var v = ta.scrollHeight || 0;
    var max = (ta.closest && ta.closest('.nt-side')) ? 320 : 420;
    ta.style.height = Math.max(92, Math.min(v + 2, max)) + 'px';
  }
  function noteFocusInline(force) {
    var ta = document.querySelector('textarea[data-ni-ta]');
    if (!ta || !noteInline) return;
    var ae = document.activeElement;
    if (!force && ae && ae !== document.body && ae !== ta) return;
    try {
      ta.focus();
      var s = noteInline.selStart, e = noteInline.selEnd;
      if (s == null || s > ta.value.length) s = ta.value.length;
      if (e == null || e > ta.value.length) e = ta.value.length;
      ta.setSelectionRange(s, e);
    } catch (err) {}
    noteAutoGrow(ta);
  }
  function noteAfterEdit(ta) {
    if (!ta) return;
    if (noteInline) {
      noteInline.draft = ta.value;
      noteInline.selStart = ta.selectionStart;
      noteInline.selEnd = ta.selectionEnd;
    }
    noteAutoGrow(ta);
  }
  function noteSetStatus(txt) {
    var el = document.querySelector('[data-ni-status]');
    if (el) el.textContent = txt || '';
  }
  /* v1.25.0：随笔的进入/退出编辑只换随笔这一块 DOM。
     原实现走 renderBoard / renderAll，saveStore() 让 storeRev++ 使「今日统计」的
     insSig 变化，右侧五张小图被整块重建并重播数字滚动与 insIn 入场动画 ——
     现在今日统计、当日明细、KPI、图表一概不动，也不再有整页「收起/展开」的跳动。 */
  function notePaintHost() {
    if (state.view === 'notes') { renderNotes(); return; }
    if (state.view === 'calendar' && state.scale === 'day') {
      var host = $('dayNotes');
      if (host && host.parentNode) {
        var key = host.getAttribute('data-notes-date') || dateKey(anchorDate());
        var listBox = host.closest('.day-list');
        var top = listBox ? listBox.scrollTop : 0;
        var tmp = document.createElement('div');
        tmp.innerHTML = dayNotesHTML(key);
        var fresh = tmp.firstElementChild;
        if (fresh) {
          host.parentNode.replaceChild(fresh, host);
          if (listBox) listBox.scrollTop = top;
          if (noteInline && noteInline.host === 'day') noteFocusInline(false);
          return;
        }
      }
      renderBoard();
      return;
    }
    renderAll();
  }
  function noteStartNew(date, host) {
    if (LOCKED) { showLockGate(true); return; }
    var h = host || (state.view === 'notes' ? 'side' : 'day');
    var dk = date;
    if (!dk || !/^\d{4}-\d{2}-\d{2}$/.test(dk)) {
      dk = state.view === 'notes' ? (state.notesDay || todayStr()) : dateKey(anchorDate());
    }
    noteCommitInline({ quiet: true });
    if (state.view === 'notes') {
      state.notesDay = dk;
      state.notesCal = { year: Number(dk.slice(0, 4)), month: Number(dk.slice(5, 7)) };
      if (String(state.notesQuery || '').trim()) {
        state.notesQuery = '';
        if ($('ntSearch')) $('ntSearch').value = '';
      }
    }
    noteInline = { host: h, id: '', date: dk, isNew: true, draft: '', original: '', selStart: 0, selEnd: 0 };
    notePaintHost();
    noteFocusInline(true);
  }
  function noteStartEdit(id) {
    if (LOCKED) { showLockGate(true); return; }
    var n = noteById(id);
    if (!n) return;
    var h = state.view === 'notes' ? 'side' : 'day';
    noteCommitInline({ quiet: true });
    n = noteById(id) || n;
    var md = n.md || '';
    noteInline = { host: h, id: n.id, date: n.date, isNew: false, draft: md, original: md, selStart: md.length, selEnd: md.length };
    notePaintHost();
    noteFocusInline(true);
  }
  function noteCancelInline() {
    if (noteBlurTimer) { clearTimeout(noteBlurTimer); noteBlurTimer = 0; }
    if (!noteInline) return;
    noteInline = null;
    notePaintHost();
  }
  function noteScheduleCommit() {
    if (noteBlurTimer) clearTimeout(noteBlurTimer);
    noteBlurTimer = setTimeout(function () {
      noteBlurTimer = 0;
      var ae = document.activeElement;
      if (ae && ae.matches && ae.matches('textarea[data-ni-ta]')) return;
      if (notePending > 0) { noteScheduleCommit(); return; }
      noteCommitInline();
    }, 140);
  }
  function noteCommitInline(opts) {
    opts = opts || {};
    var quiet = !!opts.quiet;
    if (noteBlurTimer) { clearTimeout(noteBlurTimer); noteBlurTimer = 0; }
    if (!noteInline) return true;
    var cur = noteInline;
    var draft = String(cur.draft || '').replace(/\r\n?/g, '\n');
    if (!draft.trim()) {
      noteInline = null;
      if (!quiet) {
        notePaintHost();
        if (!cur.isNew) toast('内容为空，未保存修改', 'info', { low: true, ms: 1800 });
      }
      return true;
    }
    if (!cur.isNew && draft === cur.original) {
      noteInline = null;
      if (!quiet) notePaintHost();
      return true;
    }
    if (draft.length > NOTE_MD_MAX) {
      toast('这一篇太长了，拆成几篇再写', 'warn');
      notePaintHost();
      noteFocusInline(true);
      return false;
    }
    var now = Date.now();
    var old = cur.isNew ? null : noteById(cur.id);
    var item = {
      id: cur.isNew ? ('n' + now.toString(36) + Math.random().toString(36).slice(2, 7)) : cur.id,
      date: cur.date,
      md: draft,
      created: cur.isNew ? now : ((old && old.created) || now),
      updated: now
    };
    var next = notesAll().filter(function (n) { return n.id !== item.id; });
    next.push(item);
    next.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.created || 0) - (b.created || 0); });
    if (noteBytes(JSON.stringify(next)) > NOTES_TOTAL_MAX) {
      toast('随笔空间已满（图片最占地方），删掉一些旧图或旧随笔再写', 'warn', { ms: 4200 });
      notePaintHost();
      noteFocusInline(true);
      return false;
    }
    state.store.notes = next;
    saveStore();
    noteInline = null;
    state.notesCal = { year: Number(item.date.slice(0, 4)), month: Number(item.date.slice(5, 7)) };
    state.notesDay = item.date;
    if (!quiet) {
      notePaintHost();
      toast(cur.isNew ? '随笔已保存' : '随笔已更新', 'success', { low: true, ms: 1500 });
    }
    return true;
  }
  function noteBytes(str) {
    str = String(str || '');
    try { if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length; } catch (e) {}
    return str.length;
  }
  function noteDraftBytes(draft) {
    var cur = noteInline || {};
    var id = cur.id || 'n0000000000';
    var date = cur.date || '2027-01-01';
    var total = noteBytes(JSON.stringify({ id: id, date: date, md: draft, created: 0, updated: 0 })) + 2;
    notesAll().forEach(function (n) {
      if (cur.id && n.id === cur.id) return;
      total += noteBytes(JSON.stringify(n)) + 2;
    });
    return total;
  }
  function compressNoteImage(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//i.test(file.type || '')) { reject(new Error('不是图片文件')); return; }
      if (/svg/i.test(file.type || '')) { reject(new Error('暂不支持 SVG 图片')); return; }
      if (file.size > 15 * 1024 * 1024) { reject(new Error('图片超过 15MB，换一张小一点的')); return; }
      /* 用 FileReader 读成 data URL 再喂给 Image：服务端 CSP 的 img-src 只放行 'self' data:，
         blob: 会被拦掉；data: 在 GitHub Pages 与自建服务器两种部署下都稳。 */
      var img = new Image();
      img.onload = function () {
        try {
          var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
          if (!w || !h) { reject(new Error('图片尺寸无效')); return; }
          var scale = Math.min(1, 1440 / Math.max(w, h));
          var cvs = document.createElement('canvas'), ctx = cvs.getContext('2d');
          if (!ctx) { reject(new Error('当前浏览器无法压缩图片')); return; }
          var type = 'image/webp';
          try {
            var probe = document.createElement('canvas');
            probe.width = 2; probe.height = 2;
            if (probe.toDataURL('image/webp', 0.8).indexOf('data:image/webp') !== 0) type = 'image/jpeg';
          } catch (e2) { type = 'image/jpeg'; }
          var qs = [0.82, 0.72, 0.62, 0.52], best = '';
          for (var round = 0; round < 5; round++) {
            var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
            cvs.width = cw; cvs.height = ch;
            if (type === 'image/jpeg') { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cw, ch); }
            else ctx.clearRect(0, 0, cw, ch);
            ctx.drawImage(img, 0, 0, cw, ch);
            for (var qi = 0; qi < qs.length; qi++) {
              var d = cvs.toDataURL(type, qs[qi]);
              if (!best || d.length < best.length) best = d;
              if (d.length <= NOTE_IMG_MAX) { resolve(d); return; }
            }
            scale *= 0.8;
          }
          if (best && best.length <= NOTE_IMG_MAX) { resolve(best); return; }
          reject(new Error('图片内容太占空间，压缩后仍偏大'));
        } catch (err) { reject(err); }
      };
      img.onerror = function () { reject(new Error('图片无法读取')); };
      var reader = new FileReader();
      reader.onload = function () { img.src = String(reader.result || ''); };
      reader.onerror = function () { reject(new Error('图片无法读取')); };
      try { reader.readAsDataURL(file); } catch (e3) { reject(new Error('图片无法读取')); }
    });
  }
  function noteInsertText(text) {
    var ta = document.querySelector('textarea[data-ni-ta]');
    if (!ta) return;
    var s = ta.selectionStart, e = ta.selectionEnd;
    if (s == null) s = ta.value.length;
    if (e == null) e = s;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
    var pos = s + text.length;
    try {
      if (document.activeElement === ta || document.activeElement === document.body) ta.focus();
      ta.setSelectionRange(pos, pos);
    } catch (er) {}
    noteAfterEdit(ta);
  }
  function pickNoteImages() {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    inp.multiple = true;
    inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', function () {
      var files = Array.prototype.slice.call(inp.files || []);
      try { inp.parentNode.removeChild(inp); } catch (e) {}
      if (files.length) noteInsertImages(files);
    });
    inp.click();
  }
  function noteInsertImages(files) {
    var arr = [];
    for (var i = 0; i < files.length; i++) if (files[i] && /^image\//i.test(files[i].type || '')) arr.push(files[i]);
    if (!arr.length) { toast('没有可插入的图片', 'warn'); return Promise.resolve(); }
    notePending++;
    noteSetStatus('正在处理 ' + arr.length + ' 张图片…');
    var done = 0, errs = [];
    var chain = Promise.resolve();
    arr.forEach(function (f) {
      chain = chain.then(function () {
        return compressNoteImage(f).then(function (dataUrl) {
          if (!noteInline) throw new Error('编辑已结束，图片没有插入');
          var alt = String(f.name || '图片').replace(/\.[^.]+$/, '').replace(/[\[\]\(\)\n\r]/g, ' ').trim().slice(0, 40) || '图片';
          var md = '![' + alt + '](' + dataUrl + ')\n';
          if (noteDraftBytes((noteInline.draft || '') + md) > NOTES_TOTAL_MAX) throw new Error('随笔空间不够了，删掉一些旧图片再试');
          noteInsertText(md);
          done++;
        }).catch(function (e) { errs.push(((f && f.name) ? f.name + '：' : '') + ((e && e.message) || '插入失败')); });
      });
    });
    return chain.then(function () {
      notePending = Math.max(0, notePending - 1);
      noteSetStatus(done ? ('已插入 ' + done + ' 张图片') : '');
      if (done) toast('已插入 ' + done + ' 张图片', 'success', { low: true });
      if (errs.length) toast(errs[0] + (errs.length > 1 ? '（另有 ' + (errs.length - 1) + ' 张失败）' : ''), 'warn', { ms: 5000 });
      if (notePending === 0 && noteInline && document.activeElement !== document.querySelector('textarea[data-ni-ta]')) {
        noteScheduleCommit();
      }
    });
  }
  function noteReplaceSel(ta, before, after, placeholder) {
    var s = ta.selectionStart, e = ta.selectionEnd;
    var sel = ta.value.slice(s, e) || placeholder || '';
    var text = before + sel + after;
    ta.value = ta.value.slice(0, s) + text + ta.value.slice(e);
    var ns = s + before.length, ne = ns + sel.length;
    try { if (document.activeElement === ta) ta.focus(); ta.setSelectionRange(ns, ne); } catch (er) {}
    noteAfterEdit(ta);
  }
  function notePrefixLines(ta, re, make) {
    var v = ta.value, s = ta.selectionStart, e = ta.selectionEnd;
    var ls = v.lastIndexOf('\n', s - 1) + 1;
    var le = v.indexOf('\n', e);
    if (le < 0) le = v.length;
    var lines = v.slice(ls, le).split('\n');
    var all = lines.every(function (ln) { return re.test(ln); });
    lines = lines.map(function (ln, k) {
      if (all) return ln.replace(re, '');
      return re.test(ln) ? ln : make(ln, k);
    });
    var rep = lines.join('\n');
    ta.value = v.slice(0, ls) + rep + v.slice(le);
    try { if (document.activeElement === ta) ta.focus(); ta.setSelectionRange(ls, ls + rep.length); } catch (er) {}
    noteAfterEdit(ta);
  }
  function noteInsertLine(ta, line) {
    var s = ta.selectionStart, e = ta.selectionEnd;
    var pre = ta.value.slice(0, s), post = ta.value.slice(e);
    if (pre && !/\n$/.test(pre)) pre += '\n';
    var ins = line + '\n';
    if (post && !/^\n/.test(post)) ins += '\n';
    ta.value = pre + ins + post;
    var pos = pre.length + line.length + 1;
    try { if (document.activeElement === ta) ta.focus(); ta.setSelectionRange(pos, pos); } catch (er) {}
    noteAfterEdit(ta);
  }
  function noteToolAction(cmd) {
    var ta = document.querySelector('textarea[data-ni-ta]');
    if (!ta || !noteInline) return;
    if (cmd === 'bold') { noteReplaceSel(ta, '**', '**', '加粗文字'); return; }
    if (cmd === 'italic') { noteReplaceSel(ta, '*', '*', '斜体文字'); return; }
    if (cmd === 'strike') { noteReplaceSel(ta, '~~', '~~', '删除线文字'); return; }
    if (cmd === 'heading') { notePrefixLines(ta, /^#{1,4}\s+/, function (ln) { return '### ' + ln; }); return; }
    if (cmd === 'list') { notePrefixLines(ta, /^[-*+]\s+/, function (ln) { return '- ' + ln; }); return; }
    if (cmd === 'olist') { notePrefixLines(ta, /^\s*\d+[.)]\s+/, function (ln, k) { return (k + 1) + '. ' + ln; }); return; }
    if (cmd === 'quote') { notePrefixLines(ta, /^>\s?/, function (ln) { return '> ' + ln; }); return; }
    if (cmd === 'hr') { noteInsertLine(ta, '---'); return; }
    if (cmd === 'code') { noteReplaceSel(ta, '`', '`', '代码'); return; }
    if (cmd === 'codeblock') {
      var cs = ta.selectionStart, ce = ta.selectionEnd, sel = ta.value.slice(cs, ce) || '代码';
      var cp = ta.value.slice(0, cs), cq = ta.value.slice(ce);
      if (cp && !/\n$/.test(cp)) cp += '\n';
      if (cq && !/^\n/.test(cq)) cq = '\n' + cq;
      ta.value = cp + '```\n' + sel + '\n```\n' + cq;
      var cpos = cp.length + 4;
      try { if (document.activeElement === ta) ta.focus(); ta.setSelectionRange(cpos, cpos + sel.length); } catch (er) {}
      noteAfterEdit(ta);
      return;
    }
    if (cmd === 'link') {
      var s = ta.selectionStart, e = ta.selectionEnd, sel = ta.value.slice(s, e), hasSel = !!sel.trim();
      var raw = window.prompt('链接地址（http / https）', 'https://');
      if (raw === null) return;
      raw = String(raw).trim();
      if (!raw) return;
      if (!/^(https?:|mailto:)/i.test(raw)) raw = 'https://' + raw;
      if (!noteSafeHref(raw)) { toast('链接格式不对', 'warn'); return; }
      var label = hasSel ? sel : '链接文字';
      var wrap = '[' + label + '](' + raw + ')';
      ta.value = ta.value.slice(0, s) + wrap + ta.value.slice(e);
      try { if (document.activeElement === ta) ta.focus(); ta.setSelectionRange(s + 1, s + 1 + label.length); } catch (er) {}
      noteAfterEdit(ta);
      return;
    }
    if (cmd === 'image') { pickNoteImages(); return; }
  }
  function deleteNoteById(id) {
    if (noteInline && noteInline.id === id) noteInline = null;
    state.store.notes = notesAll().filter(function (n) { return n.id !== id; });
    saveStore();
    notePaintHost();
    toast('已删除这篇随笔', 'info', { low: true });
  }
  function askDeleteNote(id) {
    var n = noteById(id);
    if (!n) return;
    openConfirmCustom('删除这篇随笔？', noteDateLabel(n.date) + '的这篇随笔会被删除，其它设备也会同步删除，删掉就找不回来了。', '确认删除', function () {
      deleteNoteById(id);
    });
  }
  function openNoteLightbox(src) {
    var lb = $('noteLightbox'), im = $('noteLightboxImg');
    if (!lb || !im || !src) return;
    im.src = src;
    lb.hidden = false;
  }
  function closeNoteLightbox() {
    var lb = $('noteLightbox'), im = $('noteLightboxImg');
    if (lb) lb.hidden = true;
    if (im) im.removeAttribute('src');
  }
  function bindNoteGlobal() {
    if (bindNoteGlobal._done) return;
    bindNoteGlobal._done = true;
    document.addEventListener('keydown', function (e) {
      var ta = e.target;
      if (ta && ta.matches && ta.matches('textarea[data-ni-ta]')) {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); noteCancelInline(); return; }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); noteCommitInline(); return; }
        return;
      }
      var ed = e.target && e.target.closest ? e.target.closest('[data-note-edit]') : null;
      if (ed && e.key === 'Enter' && !e.target.closest('a')) { e.preventDefault(); noteStartEdit(ed.getAttribute('data-note-edit')); }
    }, true);
    document.addEventListener('input', function (e) {
      var ta = e.target;
      if (!ta || !ta.matches || !ta.matches('textarea[data-ni-ta]')) return;
      noteAfterEdit(ta);
    });
    document.addEventListener('focusout', function (e) {
      var ta = e.target;
      if (!ta || !ta.matches || !ta.matches('textarea[data-ni-ta]')) return;
      if (noteInline) { noteInline.draft = ta.value; noteInline.selStart = ta.selectionStart; noteInline.selEnd = ta.selectionEnd; }
      noteScheduleCommit();
    });
    ['keyup', 'mouseup', 'select', 'click', 'input'].forEach(function (ev) {
      document.addEventListener(ev, function (e) {
        var ta = e.target;
        if (!ta || !ta.matches || !ta.matches('textarea[data-ni-ta]')) return;
        if (noteInline) { noteInline.selStart = ta.selectionStart; noteInline.selEnd = ta.selectionEnd; }
      });
    });
    document.addEventListener('mousedown', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.ni-tools button') : null;
      if (b) e.preventDefault();
    });
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.ni-tools button[data-ni]') : null;
      if (!b) return;
      e.preventDefault();
      noteToolAction(b.getAttribute('data-ni'));
    });
    document.addEventListener('paste', function (e) {
      var ta = e.target;
      if (!ta || !ta.matches || !ta.matches('textarea[data-ni-ta]')) return;
      var cd = e.clipboardData;
      if (!cd) return;
      var imgs = [];
      if (cd.items) {
        for (var i = 0; i < cd.items.length; i++) {
          var it = cd.items[i];
          if (it && it.kind === 'file' && /^image\//i.test(it.type || '')) {
            var f = it.getAsFile();
            if (f) imgs.push(f);
          }
        }
      } else if (cd.files) {
        for (var k = 0; k < cd.files.length; k++) if (/^image\//i.test(cd.files[k].type || '')) imgs.push(cd.files[k]);
      }
      if (!imgs.length) return;
      e.preventDefault();
      if (noteInline) { noteInline.selStart = ta.selectionStart; noteInline.selEnd = ta.selectionEnd; }
      noteInsertImages(imgs);
    });
    document.addEventListener('dragover', function (e) {
      var ta = e.target;
      if (ta && ta.matches && ta.matches('textarea[data-ni-ta]') && e.dataTransfer && e.dataTransfer.types &&
          Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) e.preventDefault();
    });
    document.addEventListener('drop', function (e) {
      var ta = e.target;
      if (!ta || !ta.matches || !ta.matches('textarea[data-ni-ta]')) return;
      var dt = e.dataTransfer;
      if (!dt || !dt.files || !dt.files.length) return;
      var imgs = [];
      for (var i = 0; i < dt.files.length; i++) if (/^image\//i.test(dt.files[i].type || '')) imgs.push(dt.files[i]);
      if (!imgs.length) return;
      e.preventDefault();
      if (noteInline) { noteInline.selStart = ta.selectionStart; noteInline.selEnd = ta.selectionEnd; }
      noteInsertImages(imgs);
    });
  }
  function bindNotes() {
    bindNoteGlobal();
    var view = $('view-notes');
    if (view) {
      view.addEventListener('click', function (e) {
        var t = e.target;
        if (!t || !t.closest) return;
        if (t.closest('.note-inline')) return;
        var cell = t.closest('.nt-cell[data-nt-date]');
        if (cell) {
          var cdk = cell.getAttribute('data-nt-date');
          if (noteInline) noteCommitInline({ quiet: true });
          state.notesDay = cdk;
          renderNotes();
          return;
        }
        var add = t.closest('[data-note-new]');
        if (add) { noteStartNew(add.getAttribute('data-note-new'), 'side'); return; }
        if (t.closest('.nt-body a')) return;
        var im = t.closest('.nt-body img');
        if (im) { openNoteLightbox(im.getAttribute('src')); return; }
        var edit = t.closest('[data-note-edit]');
        if (edit) { noteStartEdit(edit.getAttribute('data-note-edit')); return; }
        var del = t.closest('[data-note-del]');
        if (del) {
          var did = del.getAttribute('data-note-del');
          if (noteInline) { noteCommitInline({ quiet: true }); notePaintHost(); }
          askDeleteNote(did);
          return;
        }
        var jump = t.closest('[data-nt-jump]');
        if (jump) {
          var jd = jump.getAttribute('data-nt-jump');
          if (noteInline) noteCommitInline({ quiet: true });
          state.notesQuery = '';
          if ($('ntSearch')) $('ntSearch').value = '';
          state.notesCal = { year: Number(jd.slice(0, 4)), month: Number(jd.slice(5, 7)) };
          state.notesDay = jd;
          renderNotes();
          var card = view.querySelector('.nt-card[data-note-id]');
          if (card && card.scrollIntoView) { try { card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (er) {} }
          return;
        }
        if (t.closest('#ntClearSearch')) {
          state.notesQuery = '';
          if ($('ntSearch')) $('ntSearch').value = '';
          renderNotes();
          if ($('ntSearch')) $('ntSearch').focus();
          return;
        }
      });
    }
    var dayBox = $('calDayBoard');
    if (dayBox) {
      dayBox.addEventListener('click', function (e) {
        var t = e.target;
        if (!t || !t.closest) return;
        if (t.closest('.note-inline')) return;
        var add = t.closest('[data-note-new]');
        if (add) { noteStartNew(add.getAttribute('data-note-new'), 'day'); return; }
        if (t.closest('a')) return;
        var img = t.closest('.nt-body img');
        if (img) { openNoteLightbox(img.getAttribute('src')); return; }
        var edit = t.closest('[data-note-edit]');
        if (edit) { noteStartEdit(edit.getAttribute('data-note-edit')); return; }
        var del = t.closest('[data-note-del]');
        if (del) {
          var did = del.getAttribute('data-note-del');
          if (noteInline) { noteCommitInline({ quiet: true }); notePaintHost(); }
          askDeleteNote(did);
          return;
        }
      });
    }
    if ($('ntPrev')) $('ntPrev').addEventListener('click', function () { notesShiftMonth(-1); });
    if ($('ntNext')) $('ntNext').addEventListener('click', function () { notesShiftMonth(1); });
    if ($('ntToday')) $('ntToday').addEventListener('click', notesGoToday);
    if ($('ntAddBtn')) $('ntAddBtn').addEventListener('click', function () { noteStartNew(state.notesDay || todayStr(), 'side'); });
    if ($('ntSearch')) $('ntSearch').addEventListener('input', function () {
      state.notesQuery = this.value || '';
      renderNotes();
    });
    if ($('noteLightbox')) $('noteLightbox').addEventListener('click', closeNoteLightbox);
  }

  /* ---------------- 视图 / 分段控件 ---------------- */
  /* 魔方统计是一个独立子应用：iframe 只在第一次进这一页时才加载，
     两边各用各的 localStorage（cubeLedger_v1 / qingzhang.*），互不读写。 */
  function cubePing() {
    var f = $('cubeFrame'), veil = $('cubeLoading');
    if (veil) veil.hidden = true;
    if (!f || !f.contentWindow) return;
    try {
      f.contentWindow.postMessage({ __ledgerTheme: state.theme, __ledgerCubeVisible: true }, '*');
    } catch (e) { /* noop */ }
  }
  function mountCube() {
    var f = $('cubeFrame'), veil = $('cubeLoading');
    if (!f) return;
    if (LOCKED) return;        /* 没连仓库：iframe 连挂都不挂，子页那份数据也不落盘 */
    /* 私人仓库还在取魔方数据时先不挂 iframe —— 免得先画一屏空白再刷新 */
    if (window.__cubeDataReady === false) { setTimeout(mountCube, 120); return; }
    if (!f.getAttribute('src')) {
      /* v1.12.5：遮罩留到子页真的 load 再收。之前挂上 src 就先把遮罩藏了，
         子页还没画完的那几百毫秒是一片空白，看着就像「点了没反应」。 */
      if (veil) veil.hidden = false;
      clearTimeout(mountCube._veil);
      mountCube._veil = setTimeout(function () { if (veil) veil.hidden = true; }, 8000);
      f.setAttribute('src', 'cube.html?v=' + ASSET_V);
    }
    if (!f.__cubeBound) {
      f.__cubeBound = true;
      f.addEventListener('load', function () {
        f.__cubeLoaded = true;
        clearTimeout(mountCube._veil);
        cubePing();
      });
    }
    if (f.__cubeLoaded) cubePing();
  }
  function bindCubeFrame() {
    document.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('.cm-row') : null;
      if (!t) return;
      var filter = { tab: t.getAttribute('data-cube-jump') };
      var pv = t.getAttribute('data-v') || '';
      if (pv === '未填写' || pv === '未识别省份') pv = '__unknown__';
      filter[t.getAttribute('data-cube-key')] = pv;
      jumpCube(filter);
    });
    var b = $('cubeOpenBtn');
    if (b) b.addEventListener('click', function () { window.open('cube.html?v=' + ASSET_V, '_blank', 'noopener'); });
    var g = $('cubeGotoBtn');
    if (g) g.addEventListener('click', function () { setView('cube'); });
    var mini = $('cubeGotoMini');
    if (mini) mini.addEventListener('click', function () { jumpCube({ tab: 'cubes' }); });
    /* 魔方子页在另一个 localStorage 键里写数据，storage 事件同步刷新总览卡 */
    window.addEventListener('storage', function (e) {
      if (e && e.key === 'cubeLedger_v1') renderCubeOverview();
    });
  }


  /* v1.0.28：侧栏高亮是一块会走的底色，不是每项各自的背景。
     快速连点时先从 computed transform 读出当前位置冻住，再奔向新目标，
     所以不会闪回起点；缓动尾段带一点回弹。文字和图标始终不参与位移。 */
  var sideGlideState = null;
  function moveSideGlide(animate) {
    var nav = document.querySelector('.sidebar .nav'), g = document.getElementById('sideNavGlide');
    if (!nav || !g) return;
    /* 「更多」在桌面是 display:none，却仍然带着 is-active —— 跳过所有不可见的
       候选，否则滑块会跑到 (0,0)，整条侧栏的高亮一起消失 */
    var cand = nav.querySelectorAll('.nav-item.is-active'), btn = null;
    for (var i = 0; i < cand.length; i++) if (cand[i].offsetWidth) { btn = cand[i]; break; }
    if (!btn) { g.style.opacity = '0'; return; }
    var to = { x: btn.offsetLeft, y: btn.offsetTop, w: btn.offsetWidth, h: btn.offsetHeight };
    g.style.opacity = '1';
    if (!animate || !sideGlideState) {
      g.style.transform = 'translate3d(' + to.x + 'px,' + to.y + 'px,0)';
      g.style.width = to.w + 'px'; g.style.height = to.h + 'px';
      sideGlideState = to; return;
    }
    var cs = getComputedStyle(g), curX = to.x, curY = to.y;
    var curW = sideGlideState.w, curH = sideGlideState.h;
    try {
      var m = cs.transform.match(/matrix\(([^)]+)\)/);
      if (m) { var v = m[1].split(',').map(Number); curX = v[4]; curY = v[5]; }
      curW = parseFloat(cs.width) || curW; curH = parseFloat(cs.height) || curH;
    } catch (e) { /* noop */ }
    g.style.transition = 'none';
    g.style.width = curW + 'px'; g.style.height = curH + 'px';
    g.style.transform = 'translate3d(' + curX + 'px,' + curY + 'px,0)';
    void g.offsetWidth;
    g.style.transition = '';
    g.style.width = to.w + 'px'; g.style.height = to.h + 'px';
    g.style.transform = 'translate3d(' + to.x + 'px,' + to.y + 'px,0)';
    sideGlideState = to;
  }
  /* v1.0.91 · 手机端顶栏放不下魔方工作台那五项，整组收进「更多」。
     条目在第一次打开时从侧栏克隆 —— 图标、文案、data-cube-tab 都跟着原节点
     走，以后改侧栏不用再同步一份清单。克隆体也带 .nav-item，所以 setView
     刷新选中态时会一起亮。 */
  function mountNavMore() {
    var nav = document.querySelector('.sidebar .nav'), sheet = $('navMoreSheet');
    if (!nav || !sheet || sheet.dataset.built) return;
    function cloneNav(el) {
      var c = el.cloneNode(true);
      c.classList.remove('is-active');
      c.removeAttribute('data-page-node-id');
      var inner = c.querySelectorAll('[data-page-node-id]');
      for (var j = 0; j < inner.length; j++) inner[j].removeAttribute('data-page-node-id');
      sheet.appendChild(c);
    }
    /* v1.22.0：随笔在手机顶栏放不下，跟魔方工作台一样收进「更多」面板 */
    var notesNav = nav.querySelector('.nav-item[data-view="notes"]');
    if (notesNav) cloneNav(notesNav);
    var src = nav.querySelectorAll('.nav-item[data-cube-tab]');
    for (var i = 0; i < src.length; i++) cloneNav(src[i]);
    sheet.dataset.built = '1';
  }
  function closeNavMore() {
    var sheet = $('navMoreSheet'), veil = $('navMoreVeil'), btn = $('navMore');
    if (!sheet || sheet.hidden) return;
    sheet.hidden = true;
    if (veil) veil.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  function openNavMore() {
    var sheet = $('navMoreSheet'), veil = $('navMoreVeil'), btn = $('navMore');
    if (!sheet) return;
    mountNavMore();
    sheet.hidden = false;
    if (veil) veil.hidden = false;
    if (btn) btn.setAttribute('aria-expanded', 'true');
  }
  function toggleNavMore() {
    var sheet = $('navMoreSheet');
    if (sheet && !sheet.hidden) closeNavMore(); else openNavMore();
  }

  /* 快捷键帮助面板：? 键唤起，Esc / 点空白 / 关闭按钮收起。
     打开时把焦点交给关闭按钮，Tab 能走完清单，关闭后归还焦点。 */
  var helpLastFocus = null;
  function toggleHelp(open) {
    var hb = $('helpBackdrop');
    if (!hb) return;
    if (open) {
      helpLastFocus = document.activeElement;
      hb.hidden = false;
      var close = $('helpClose');
      if (close) close.focus();
    } else {
      hb.hidden = true;
      if (helpLastFocus && typeof helpLastFocus.focus === 'function') helpLastFocus.focus();
      helpLastFocus = null;
    }
  }
  function bindHelp() {
    var hb = $('helpBackdrop'), close = $('helpClose');
    if (!hb) return;
    if (close) close.addEventListener('click', function () { toggleHelp(false); });
    hb.addEventListener('click', function (e) { if (e.target === hb) toggleHelp(false); });
  }
  function setView(view, cubeTab) {
    if (!VIEW_META[view]) return;
    /* 离开随笔页时，把还在内联编辑的随笔先收尾保存 */
    if (noteInline && state.view === 'notes' && view !== 'notes') noteCommitInline({ quiet: true });
    /* 切页先把自定义下拉收掉：面板挂在 body 上，视图换了它不会自己消失 */
    if (window.UISelect) { try { window.UISelect.close(); } catch (e) {} }
    if (view !== 'cube') {
      var veil = $('cubeGlobalVeil');
      if (veil) { veil.classList.remove('is-on'); veil.hidden = true; }
    }
    softReset();
    /* 从有 title 的元素移进 iframe 时父页收不到 mouseout，提示会卡住不消失 */
    var stuckTip = $('hoverTip');
    if (stuckTip) stuckTip.hidden = true;
    state.view = view;
    var views = document.querySelectorAll('.view');
    for (var i = 0; i < views.length; i++) views[i].classList.toggle('is-active', views[i].id === 'view-' + view);
    var navs = document.querySelectorAll('.nav-item');
    for (var j = 0; j < navs.length; j++) {
      var item = navs[j], isCube = !!item.dataset.cubeTab;
      var on = view === 'cube'
        ? (item.dataset.view === 'cube' && item.dataset.cubeTab === (cubeTab || 'cubes'))
        : (item.dataset.view === view && !isCube);
      item.classList.toggle('is-active', on);
    }
    /* 手机端「更多」代表魔方那一整组入口：在魔方页时它自己也是选中态。
       切页顺手把面板收掉，免得停在半空挡着新页面。 */
    var moreBtn = $('navMore');
    if (moreBtn) moreBtn.classList.toggle('is-active', view === 'cube' || view === 'notes');
    closeNavMore();
    moveSideGlide(!!sideGlideState);
    /* 日历页要锁一整屏，正文底距归零，否则那 56px 会把日历顶出一截 */
    var main = document.querySelector('.main');
    if (main) main.classList.toggle('is-calendar', view === 'calendar');
    writeRoute(view, false);
    if (view === 'calendar') renderBoard();
    if (view === 'notes') renderNotes();
    if (view === 'cube') mountCube();
    requestAnimationFrame(function () {
      /* 日历在 rAF 里再排一次：此时视图已可见，格子高度才是真值，
         一屏能塞几条条目才算得准 */
      if (view === 'calendar') renderBoard();
      /* 切回日历·天时，洞察区若走了 data-static 复用（没有重绘），
         手动补播一次读数和进度条 —— 和 KPI 每次切回总览都重播保持一致。 */
      if (view === 'calendar' && state.scale === 'day') {
        var reusedIns = document.querySelector('.day-insights[data-static]');
        if (reusedIns) animateInsights(reusedIns);
      }
      resizeAll();
      /* 每次切进总览都重渲 KPI：renderKpis 里的 rollNumber 一律从 0 起播，
         数字、比例条、折线共用一个轴同起同落。原先只在 renderAll（数据变化）
         时调用，所以从日历切回来 KPI 根本不重绘，动画自然不播。 */
      if (view === 'overview') renderKpis();
      renderCharts(view);
    });
  }
  /* ---------------- 路由 ----------------
     GitHub Pages 是纯静态托管，没有服务端重写，所以走 hash 路由：
     #/home  #/calendar  #/analysis 都能直接分享、刷新、前进后退。 */
  var ROUTE_ALIAS = {
    home: 'overview', overview: 'overview', index: 'overview',
    analysis: 'overview', stats: 'overview', trend: 'overview',
    calendar: 'calendar', week: 'calendar', month: 'calendar', year: 'calendar', day: 'calendar',
    notes: 'notes', note: 'notes', '随笔': 'notes',
    cube: 'cube', '魔方': 'cube'
  };
  var ROUTE_CANON = { overview: 'home', calendar: 'calendar', notes: 'notes', cube: 'cube' };

  function parseRoute() {
    var h = String(location.hash || '').replace(/^#\/?/, '');
    h = h.split('?')[0].split('/')[0].toLowerCase();
    return ROUTE_ALIAS[h] || '';
  }
  function writeRoute(view, replace) {
    var target = '#/' + (ROUTE_CANON[view] || view);
    if (location.hash === target) return;
    if (!location.hash) replace = true;
    try {
      if (replace) history.replaceState(null, '', target);
      else history.pushState(null, '', target);
    } catch (e) { location.hash = target; }
  }
  function bindRoute() {
    function sync() {
      var v = parseRoute();
      if (v && v !== state.view) setView(v);
    }
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
  }

  /* v1.0.41：分段控件改成「按住拖过去就能选」，滑块跟手；
     按钮每次现取，后来才填进来的年份条也能直接用。 */
  function bindSeg(el, attr, handler) {
    if (!el) return;
    function btns() { return [].slice.call(el.querySelectorAll('button[' + attr + ']')); }
    /* v1.0.94：重绘不再在 pointerdown 那一刻同步发生。
       原来点一下 = 滑块刚起步 + 立刻重建整个日历，主线程被占住，动画最
       关键的起手三四帧全丢，手感就是「先顿一下，再猛地滑过去」。拖拽更糟：
       enableSegDrag 每跨一格都会 click 一次，拖过五格就重建五遍日历。
       现在 —— 按下只挪滑块（--seg-i），拖拽全程只记账，松手才重绘一次；
       重绘本身再往后放两帧，让合成器先把这一段过渡跑起来。

       v1.0.95：「快速连拖几下还是卡」的真因在这一层，两个：
         1. 每个 pointermove 都做一次 document.elementFromPoint —— 那是强制
            命中测试，会先把样式和布局算一遍。高刷鼠标一秒能送 200 多个
            move，一帧里就要算四五遍，正是「越快越卡」。
         2. 上一次松手排的那次重绘，会在下一次手势正进行时落地（280ms 后），
            刚好压在滑块动画上。
       所以：move 只记坐标，命中测试并到每帧一次（用按下时量好的按钮矩形，
       连 rect 都不用再读）；新手势一按下就取消上一次排着的重绘。 */
    /* v1.0.95：记账用「已经画出来的那一档」__segDone，而不是「上一次点到的」。
       两件事靠它变得可靠：
         1. 新手势取消掉的那次重绘，值不会被记成已画 —— 松手时发现画面对不上，
            还会补一次，不会出现「滑块停在支出、列表还是全部」。
         2. 同一档反复点、反复拖，只要画面对得上就一次都不重绘。 */
    var queued = null, queuedBusy = false, qTimer = 0, qToken = 0;
    function queueRender(v, delay) {
      queued = v;
      if (queuedBusy) return;
      queuedBusy = true;
      var my = ++qToken;
      function run() {
        qTimer = 0;
        var raf = window.requestAnimationFrame ?
          window.requestAnimationFrame.bind(window) : function (f) { return setTimeout(f, 16); };
        raf(function () {
          raf(function () {
            if (my !== qToken) return;          /* 已被新手势取消 */
            var val = queued;
            queued = null; queuedBusy = false;
            if (val !== null && val !== undefined) {
              el.__segDone = val;
              handler(val);
            }
          });
        });
      }
      if (delay) qTimer = setTimeout(run, delay); else run();
    }
    function cancelRender() {
      if (qTimer) { clearTimeout(qTimer); qTimer = 0; }
      qToken++;
      queued = null;
      queuedBusy = false;
    }
    function apply(b, now) {
      if (!b || b.parentNode !== el) return;
      var v = b.getAttribute(attr);
      btns().forEach(function (x) { x.classList.toggle('is-active', x === b); });
      var idx = btns().indexOf(b);
      el.dataset.active = String(idx);
      el.style.setProperty('--seg-n', String(btns().length || 1));
      el.style.setProperty('--seg-i', String(idx));
      if (now) {
        /* 去重状态挂在 DOM 上而不是闭包里：gotoToday() 会用 setSegActive()
           直接改选中态（进日历默认「天」），闭包里的 last 不会跟着变，
           于是那之后第一次点「月」会被当成「没变化」吞掉。 */
        var prev = el.__segLast;
        el.__segLast = v;
        if (v !== prev) {
          /* 手势还没走完（按下到松手之间）只记账：这一段的重绘由 pointerup
             统一排队，拖过的还要再等回弹走完 —— 拖过几格就重绘几次正是卡顿主因 */
          if (inGesture || el.classList.contains('is-dragging')) el.__segPending = v;
          else queueRender(v);
        }
      }
    }
    var active = el.querySelector('button.' + 'is-active[' + attr + ']');
    if (active) {
      el.__segLast = active.getAttribute(attr);
      el.__segDone = el.__segLast;
    }
    el.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[' + attr + ']') : null;
      apply(b, true);
    });
    /* v1.0.66：这套拖拽用独立的 data-seg-press 标记。
       之前和 enableSegDrag 共用 data-seg-drag，而后者在绑定时把它永久置 1，
       导致 bindSeg 的 pointermove 守卫恒通过 —— 纯 hover 就跟随滑块，
       点一下 pointerup 置 0 才恢复。改用独立标记彻底隔离两个系统。 */
    var pressBtn = null, pressRects = null, moved = false, inGesture = false;
    var moveRaf = 0, mx = 0, my = 0;
    /* 命中测试：用按下那一刻量好的矩形算，不再每次 elementFromPoint。
       一次手势里控件不会动，矩形是常量。 */
    function btnAt(x, y) {
      if (!pressRects) return null;
      for (var i = 0; i < pressRects.length; i++) {
        var r = pressRects[i];
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return r.btn;
      }
      return null;
    }
    function flushMove() {
      moveRaf = 0;
      if (el.dataset.segPress !== '1') return;
      var b = btnAt(mx, my);
      if (b && b !== pressBtn) {
        pressBtn = b;
        moved = true;
        apply(b, false);
        /* 落点记在 DOM 上：拖拽中只攒着，等松手再重绘一次 */
        el.__segLast = b.getAttribute(attr);
        el.__segPending = b.getAttribute(attr);
      }
    }
    el.addEventListener('pointerdown', function (e) {
      var b = e.target.closest ? e.target.closest('button[' + attr + ']') : null;
      if (!b) return;
      /* 上一次松手排的那次重绘，不能落在这次手势中间 */
      cancelRender();
      el.dataset.segPress = '1';
      pressBtn = b;
      moved = false;
      inGesture = true;
      mx = e.clientX; my = e.clientY;
      pressRects = btns().map(function (x) {
        var r = x.getBoundingClientRect();
        return { btn: x, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });
      /* 手还没抬，只挪滑块；数据等 pointerup 再说 */
      apply(b, false);
    });
    el.addEventListener('pointermove', function (e) {
      if (el.dataset.segPress !== '1') return;
      if (e.pointerType === 'mouse' && !(e.buttons & 1)) { el.dataset.segPress = '0'; pressBtn = null; return; }
      mx = e.clientX; my = e.clientY;
      /* 一帧只算一次：高刷设备一秒送两百个 move，逐个处理等于白烧四五遍 */
      if (!moveRaf) moveRaf = window.requestAnimationFrame ?
        window.requestAnimationFrame(flushMove) : setTimeout(flushMove, 16);
    });
    document.addEventListener('pointerup', function () {
      if (moveRaf) {
        if (window.cancelAnimationFrame) window.cancelAnimationFrame(moveRaf);
        moveRaf = 0;
        flushMove();
      }
      if (el.dataset.segPress !== '1') { el.__segPending = null; return; }
      var dragging = moved || el.classList.contains('is-dragging');
      el.dataset.segPress = '0';
      var b = pressBtn;
      pressBtn = null;
      pressRects = null;
      var final = b ? b.getAttribute(attr) : null;
      if (b) apply(b, true);
      el.__segPending = null;
      inGesture = false;
      /* 跟画面对不上才重绘。拖过一段的手势等回弹走完（280ms）再画 ——
         那段时间主线程得空着，滑块才不掉帧；这期间再按下会被 cancelRender 撤掉。 */
      if (final !== null && final !== el.__segDone) queueRender(final, dragging ? 280 : 0);
    });
    document.addEventListener('pointercancel', function () {
      el.dataset.segPress = '0';
      pressBtn = null;
      pressRects = null;
      inGesture = false;
      el.__segPending = null;
    });
  }
  function setSegActive(el, attr, value) {
    if (!el) return;
    var btns = Array.prototype.slice.call(el.querySelectorAll('button[' + attr + ']'));
    var idx = 0;
    btns.forEach(function (b, i) {
      var on = b.getAttribute(attr) === String(value);
      b.classList.toggle('is-active', on);
      if (on) idx = i;
    });
    el.dataset.active = String(idx);
    el.style.setProperty('--seg-n', String(btns.length || 1));
    el.style.setProperty('--seg-i', String(idx));
    /* 同步给 bindSeg 的去重标记，否则程序化改选中态之后，下一次点回同值会被吞。
       __segDone 一并写：调用方改完选中态通常会自己重绘，这之后画面对得上。 */
    el.__segLast = String(value);
    el.__segDone = String(value);
    resetSegInd(el);
  }

  /* ---------------- Toast ----------------
     v1.0.38：加两档。
       opts.center —— 「已记下」那颗走屏幕正中、字号放大，记账是这一天的正事，
                      缩在右下角太像个通知。
       opts.sub    —— 第二行放这条记录本身（备注 · 分类 / 子类 · 日期），
                      刚存完就能核对，不用再翻列表。
     其余提示维持右下角小条，不抢戏。 */
  function toast(msg, kind, opts) {
    var stack = $('toastStack');
    if (!stack) return;
    opts = opts || {};
    var el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '') + (opts.center ? ' is-center' : '') + (opts.low ? ' is-low' : '');
    /* 正中那颗带一个勾：一眼是「成了」，不是「有事」。其余提示还是小圆点。 */
    /* #5 分级图标：success 勾、warn 叹号、error 叉、info 圆点，
       center 那颗保留原来的大勾。不靠颜色单独传递语义。 */
    var kindIcons = {
      success: '<svg viewBox="0 0 24 24" fill="none"><path d="m5 12.5 4.5 4.5L19 7.5" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      warn: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 6v8M12 17.5v.5" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
      error: '<svg viewBox="0 0 24 24" fill="none"><path d="M7 7l10 10M17 7 7 17" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>',
      info: '<svg viewBox="0 0 24 24" fill="none"><path d="M12 11v6M12 7.5v.5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>'
    };
    var mark = opts.center
      ? '<i class="t-ico" aria-hidden="true">' + kindIcons.success + '</i>'
      : (kindIcons[kind]
        ? '<i class="t-ico t-ico-sm" aria-hidden="true">' + kindIcons[kind] + '</i>'
        : '<i></i>');
    el.innerHTML = mark + '<span class="t-main">' + esc(msg) + '</span>' +
      (opts.sub ? '<span class="t-sub">' + esc(opts.sub) + '</span>' : '');
    stack.appendChild(el);
    var life = opts.ms || (opts.center ? 2100 : 2600);
    setTimeout(function () {
      el.classList.add('is-out');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 360);
    }, life);
  }

  /* ---------------- 自定义日历选择器 ---------------- */
  var dp = { open: false, view: 'days', year: 2026, month: 11, selected: '' };
  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function dateKey(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function setDateValue(s) {
    var hidden = $('fDate');
    if (hidden) hidden.value = s || '';
    var disp = $('dateDisplay');
    if (disp) disp.textContent = s ? (s + ' · ' + weekLabel(s)) : '选择日期';
    /* 格子弹窗里日期收成标题下一颗胶囊：点的就是那一格，不用再占一行 */
    var chip = $('modalChip');
    if (chip && s) {
      var mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
      chip.textContent = mm ? (Number(mm[1]) + ' 年 ' + Number(mm[2]) + ' 月 ' + Number(mm[3]) + ' 日 · ' + weekLabel(s))
        : (s + ' · ' + weekLabel(s));
    }
    dp.selected = s || '';
    if (s) {
      var m = /^(\d{4})-(\d{2})-\d{2}$/.exec(s);
      if (m) { dp.year = Number(m[1]); dp.month = Number(m[2]); dp.view = 'days'; }
    }
    if (dp.open) renderDp();
    refreshSaveLabel();
  }
  function renderDp() {
    var title = $('dpTitle'), daysBox = $('dpDays'), monthsBox = $('dpMonths');
    if (!title || !daysBox || !monthsBox) return;
    title.textContent = dp.view === 'days' ? (dp.year + '年 ' + dp.month + '月') : (dp.year + '年 · 选择月份');
    daysBox.hidden = dp.view !== 'days';
    monthsBox.hidden = dp.view !== 'months';
    if (dp.view === 'months') {
      monthsBox.innerHTML = MONTH_CN.map(function (n, i) {
        return '<button type="button" class="dp-month' + (i + 1 === dp.month ? ' is-active' : '') + '" data-month="' + (i + 1) + '">' + n + '</button>';
      }).join('');
      return;
    }
    var first = new Date(dp.year, dp.month - 1, 1);
    var offset = first.getDay();
    var daysInMonth = new Date(dp.year, dp.month, 0).getDate();
    var count = Math.ceil((offset + daysInMonth) / 7) * 7;
    var today = todayStr();
    var html = '';
    for (var i = 0; i < count; i++) {
      var d = new Date(dp.year, dp.month - 1, 1 - offset + i);
      var key = dateKey(d);
      var cls = 'dp-day';
      if (d.getMonth() !== dp.month - 1) cls += ' is-other';
      if (key === today) cls += ' is-today';
      if (key === dp.selected) cls += ' is-selected';
      html += '<button type="button" class="' + cls + '" data-date="' + key + '" aria-label="' + key + '">' + d.getDate() + '</button>';
    }
    var grid = $('dpGrid');
    if (grid) grid.innerHTML = html;
  }
  function openDp() {
    var pop = $('datePop'), field = $('dateField');
    if (!pop || !field) return;
    dp.open = true;
    pop.hidden = false;
    field.classList.add('is-open');
    field.setAttribute('aria-expanded', 'true');
    renderDp();
    var rect = field.getBoundingClientRect();
    var h = pop.offsetHeight;
    if (rect.bottom + 8 + h > window.innerHeight - 12) {
      pop.style.top = 'auto'; pop.style.bottom = 'calc(100% + 8px)';
    } else {
      pop.style.top = 'calc(100% + 8px)'; pop.style.bottom = 'auto';
    }
  }
  function closeDp() {
    var pop = $('datePop'), field = $('dateField');
    dp.open = false;
    if (pop) pop.hidden = true;
    if (field) { field.classList.remove('is-open'); field.setAttribute('aria-expanded', 'false'); }
  }
  function shiftDp(delta) {
    if (dp.view === 'months') {
      dp.year += delta;
    } else {
      dp.month += delta;
      if (dp.month < 1) { dp.month = 12; dp.year -= 1; }
      else if (dp.month > 12) { dp.month = 1; dp.year += 1; }
    }
    renderDp();
  }
  function bindDatePicker() {
    var field = $('dateField'), wrap = $('dateWrap');
    if (!field || !wrap) return;
    field.addEventListener('click', function (e) {
      e.stopPropagation();
      if (dp.open) closeDp(); else openDp();
    });
    if ($('dpPrev')) $('dpPrev').addEventListener('click', function () { shiftDp(-1); });
    if ($('dpNext')) $('dpNext').addEventListener('click', function () { shiftDp(1); });
    if ($('dpTitle')) $('dpTitle').addEventListener('click', function () {
      dp.view = dp.view === 'days' ? 'months' : 'days';
      renderDp();
    });
    var grid = $('dpGrid');
    if (grid) grid.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-date]');
      if (!b) return;
      var key = b.dataset.date;
      var m = /^(\d{4})-(\d{2})/.exec(key);
      if (m) { dp.year = Number(m[1]); dp.month = Number(m[2]); }
      setDateValue(key);
      closeDp();
      field.focus();
    });
    var months = $('dpMonths');
    if (months) months.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-month]');
      if (!b) return;
      dp.month = Number(b.dataset.month);
      dp.view = 'days';
      renderDp();
    });
    if ($('dpToday')) $('dpToday').addEventListener('click', function () {
      setDateValue(todayStr()); closeDp(); field.focus();
    });
    if ($('dpClose')) $('dpClose').addEventListener('click', function () { closeDp(); });
    document.addEventListener('click', function (e) {
      if (dp.open && !wrap.contains(e.target)) closeDp();
    });
    document.addEventListener('keydown', function (e) {
      if (!dp.open || !wrap.contains(document.activeElement)) return;
      var step = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 })[e.key];
      if (step === undefined) return;
      e.preventDefault();
      var base = dp.selected ? new Date(dp.selected + 'T00:00:00') : new Date();
      if (isNaN(base.getTime())) base = new Date();
      base.setDate(base.getDate() + step);
      setDateValue(dateKey(base));
    });
  }

  /* ---------------- 通用日期浮层（报销卡） ----------------
     记账弹窗那颗 #datePop 是绑死在 #dateField 上的，报销卡里有 N 个日期框
     （添加行一个、列表每行一个），所以另起一颗可移动的浮层：
     样式整套沿用 .date-pop / .dp-*，只是挂到 body 上按锚点定位。
     点日期 = 选中并关闭；点「完成」只关不选；Esc / 点外面都关。 */
  var gp = { el: null, open: false, view: 'days', year: 0, month: 0, value: '', anchor: null, onPick: null };

  function gpBuild() {
    if (gp.el) return gp.el;
    var el = document.createElement('div');
    el.className = 'date-pop gp-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', '选择日期');
    el.hidden = true;
    el.innerHTML =
      '<div class="dp-head">' +
      '<button type="button" class="dp-nav" data-gp="prev" aria-label="上一页">' +
      '<svg viewBox="0 0 24 24" fill="none"><path d="m15 6-6 6 6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
      '<button type="button" class="dp-title" data-gp="title" aria-label="切换月份选择">—</button>' +
      '<button type="button" class="dp-nav" data-gp="next" aria-label="下一页">' +
      '<svg viewBox="0 0 24 24" fill="none"><path d="m9 6 6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
      '</div>' +
      '<div class="dp-week"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>' +
      '<div class="dp-view" data-gp="days"><div class="dp-grid" data-gp="grid"></div></div>' +
      '<div class="dp-view dp-months" data-gp="months" hidden></div>' +
      '<div class="dp-foot"><button type="button" class="link-btn" data-gp="today">回到今天</button>' +
      '<button type="button" class="dp-close" data-gp="close">完成</button></div>';
    document.body.appendChild(el);
    gp.el = el;
    el.addEventListener('click', gpOnClick);
    document.addEventListener('click', function (e) {
      if (!gp.open) return;
      if (el.contains(e.target)) return;
      if (e.target.closest && e.target.closest('.ri-date-btn, .pr-date')) return;
      gpClose();
    });
    document.addEventListener('keydown', function (e) { if (gp.open && e.key === 'Escape') gpClose(); });
    window.addEventListener('resize', function () { if (gp.open) gpPlace(); });
    return el;
  }
  function gpRender() {
    var el = gp.el;
    if (!el) return;
    var title = el.querySelector('[data-gp="title"]');
    var daysBox = el.querySelector('[data-gp="days"]');
    var monthsBox = el.querySelector('[data-gp="months"]');
    var grid = el.querySelector('[data-gp="grid"]');
    title.textContent = gp.view === 'days' ? (gp.year + '年 ' + gp.month + '月') : (gp.year + '年 · 选择月份');
    daysBox.hidden = gp.view !== 'days';
    monthsBox.hidden = gp.view !== 'months';
    if (gp.view === 'months') {
      monthsBox.innerHTML = MONTH_CN.map(function (n, i) {
        return '<button type="button" class="dp-month' + (i + 1 === gp.month ? ' is-active' : '') +
          '" data-gp-month="' + (i + 1) + '">' + n + '</button>';
      }).join('');
      return;
    }
    var first = new Date(gp.year, gp.month - 1, 1);
    var offset = first.getDay();
    var daysInMonth = new Date(gp.year, gp.month, 0).getDate();
    var count = Math.ceil((offset + daysInMonth) / 7) * 7;
    var today = todayStr();
    var html = '';
    for (var i = 0; i < count; i++) {
      var d = new Date(gp.year, gp.month - 1, 1 - offset + i);
      var key = dateKey(d);
      var cls = 'dp-day';
      if (d.getMonth() !== gp.month - 1) cls += ' is-other';
      if (key === today) cls += ' is-today';
      if (key === gp.value) cls += ' is-selected';
      html += '<button type="button" class="' + cls + '" data-gp-day="' + key + '" aria-label="' + key + '">' + d.getDate() + '</button>';
    }
    grid.innerHTML = html;
  }
  function gpPlace() {
    var el = gp.el, a = gp.anchor;
    if (!el || !a) return;
    var r = a.getBoundingClientRect();
    var w = el.offsetWidth || 302, h = el.offsetHeight || 360;
    var left = Math.min(Math.max(10, r.left), Math.max(10, window.innerWidth - w - 10));
    var top = r.bottom + 8;
    if (top + h > window.innerHeight - 10) top = Math.max(10, r.top - h - 8);
    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
  }
  function gpShift(delta) {
    if (gp.view === 'months') gp.year += delta;
    else {
      gp.month += delta;
      if (gp.month < 1) { gp.month = 12; gp.year -= 1; }
      else if (gp.month > 12) { gp.month = 1; gp.year += 1; }
    }
    gpRender();
  }
  function gpOnClick(e) {
    var t = e.target.closest ? e.target : null;
    if (!t) return;
    if (t.closest('[data-gp="prev"]')) { gpShift(-1); return; }
    if (t.closest('[data-gp="next"]')) { gpShift(1); return; }
    if (t.closest('[data-gp="title"]')) { gp.view = gp.view === 'days' ? 'months' : 'days'; gpRender(); return; }
    var mBtn = t.closest('[data-gp-month]');
    if (mBtn) { gp.month = Number(mBtn.getAttribute('data-gp-month')); gp.view = 'days'; gpRender(); return; }
    if (t.closest('[data-gp="today"]')) { gpPick(todayStr()); return; }
    if (t.closest('[data-gp="close"]')) { gpClose(); return; }
    var day = t.closest('[data-gp-day]');
    if (day) gpPick(day.getAttribute('data-gp-day'));
  }
  function gpPick(key) {
    var cb = gp.onPick;
    gpClose();
    if (cb) cb(key);
  }
  function gpOpen(anchor, value, onPick) {
    gpBuild();
    gp.anchor = anchor;
    gp.onPick = onPick || null;
    gp.value = /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : '';
    var m = /^(\d{4})-(\d{2})/.exec(gp.value);
    var d = new Date();
    gp.year = m ? Number(m[1]) : d.getFullYear();
    gp.month = m ? Number(m[2]) : (d.getMonth() + 1);
    gp.view = 'days';
    gp.open = true;
    gp.el.hidden = false;
    gp.el.classList.add('is-open');
    gpRender();
    gpPlace();
    if (anchor && anchor.classList) anchor.classList.add('is-open');
  }
  function gpClose() {
    if (!gp.el || !gp.open) return;
    gp.open = false;
    gp.el.hidden = true;
    gp.el.classList.remove('is-open');
    if (gp.anchor && gp.anchor.classList) gp.anchor.classList.remove('is-open');
    gp.anchor = null;
  }


  /* ---------------- 弹窗：记账 ---------------- */
  /* 天页内嵌记账表单：与弹窗共用一套落库逻辑，只是字段前缀不同。
     用独立前缀避免和弹窗的 id 撞车，两个入口可以同时存在于 DOM 里。 */
  var quickType = 'expense';
  /* 本次渲染识别出的「每月固定支出」候选，供点击补录时按下标取用 */
  var dueList = [];
  /* 手动改过分类就别再被自动识别抢回去；两个入口各记一份 */
  var modalCatManual = false, quickCatManual = false;
  /* 展开框里的每个 option 都带分类文字色与同色淡底，
     select 本体跟着当前选中项换色，深色主题自动派生浅色文字。 */
  function optionPaint(p, col) {
    return ' style="color:' + catInk(p, col) + ';background-color:' + mixColor(col, p.surface, .86) + ';"';
  }
  function paintSelect(sel) {
    if (!sel) return;
    var opt = sel.options[sel.selectedIndex];
    if (!opt) return;
    var c = opt.getAttribute('data-c') || '';
    if (!c) {
      sel.style.color = ''; sel.style.backgroundColor = ''; sel.style.borderColor = '';
      if (window.UISelect) { try { UISelect.syncAll(); } catch (e) {} }
      return;
    }
    var p = palette();
    sel.style.color = catInk(p, c);
    sel.style.backgroundColor = mixColor(c, p.surface, .9);
    sel.style.borderColor = mixColor(c, p.border, .55);
    /* v1.9.0：option 的底色也是渲染时算好的内联值，切主题后要一起重刷，
       否则展开列表仍是浅色（原生下拉不跟 CSS 变量走）。 */
    for (var oi = 0; oi < sel.options.length; oi++) {
      var o = sel.options[oi], oc = o.getAttribute('data-c');
      if (!oc) continue;
      o.setAttribute('style', 'color:' + catInk(p, oc) + ';background-color:' + mixColor(oc, p.surface, .86) + ';');
    }
    /* 原生 select 已经隐身了，颜色只有同步到自绘 trigger 上才看得见 */
    if (window.UISelect) { try { UISelect.syncAll(); } catch (e) {} }
  }
  function fillQuickCats() {
    var sel = $('qCategory');
    if (!sel) return;
    var cats = quickType === 'income' ? INCOME_CATS : EXPENSE_CATS;
    var p = palette();
    sel.innerHTML = cats.map(function (c) {
      var col = catColor(p, c);
      return '<option value="' + esc(c) + '" data-c="' + col + '"' + optionPaint(p, col) + '>' + esc(c) + '</option>';
    }).join('');
    paintSelect(sel);
    fillQuickSubs();
  }
  function fillQuickSubs() {
    var sel = $('qSub');
    if (!sel) return;
    var cat = ($('qCategory') && $('qCategory').value) || '餐饮';
    var p = palette(), base = catColor(p, cat), names = subCatNames(cat);
    sel.innerHTML = '<option value="" data-c="' + base + '"' + optionPaint(p, base) + '>自动识别</option>' +
      names.map(function (n, i) {
        var step = names.length <= 1 ? .1 : (i / Math.max(1, names.length - 1)) * .5;
        var col = mixColor(base, p.surface, .1 + step * .45);
        return '<option value="' + esc(n) + '" data-c="' + col + '"' + optionPaint(p, col) + '>' + esc(n) + '</option>';
      }).join('');
    paintSelect(sel);
  }
  /* 每日体重：和账目共用 store / localStorage / 云同步，按日期一个键 */
  function submitWeight(e) {
    e.preventDefault();
    var inp = $('weightInput');
    var v = Number(inp && inp.value);
    if (!isFinite(v) || v < 20 || v > 300) { toast('体重请填 20 — 300 kg', 'warn'); return; }
    var key = $('weightDate') ? $('weightDate').value : dateKey(anchorDate());
    state.store.weights = state.store.weights || {};
    state.store.weights[key] = Math.round(v * 10) / 10;
    if (!Array.isArray(state.store.weightCleared)) state.store.weightCleared = [];
    state.store.weightCleared = state.store.weightCleared.filter(function (k) { return k !== key; });
    saveStore();
    renderAll();
    toast('已记录 ' + state.store.weights[key].toFixed(1) + ' kg', 'success');
  }
  function clearWeight() {
    var key = $('weightDate') ? $('weightDate').value : dateKey(anchorDate());
    if (state.store.weights) delete state.store.weights[key];
    if (!Array.isArray(state.store.weightCleared)) state.store.weightCleared = [];
    if (state.store.weightCleared.indexOf(key) === -1) state.store.weightCleared.push(key);
    saveStore();
    renderAll();
    toast('已删除这天的体重', 'info');
  }
  /* 天页快速表单：备注末尾写数字就自动填金额，和弹窗表单同一套体验。
     支持「午餐 35」「午餐35」「房租 2800.50」「¥88」；只在金额为空时填，
     不覆盖已经手填的数。失焦 / 回车 / 保存前各调用一次，确保任何操作路径都能识别。 */
  /* 金额框支持四则运算：`12.5+8`、`36/2`、`(15+8)*2`。
     自己写递归下降而不是 new Function —— 备注是用户输入，绝不进 eval。
     只认数字、小数点、四则符号和括号，其它字符一律判非法。 */
  function calcExpr(src) {
    var s = String(src).replace(/[×✕xX]/g, '*').replace(/[÷]/g, '/').replace(/\s+/g, '');
    if (!s || !/[+\-*/]/.test(s) || !/^[\d.+\-*/()]+$/.test(s)) return NaN;
    var i = 0;
    function num() {
      var st = i;
      while (i < s.length && /[\d.]/.test(s.charAt(i))) i++;
      if (st === i) return NaN;
      var v = parseFloat(s.slice(st, i));
      return isFinite(v) ? v : NaN;
    }
    function factor() {
      if (s.charAt(i) === '(') { i++; var v = expr(); if (s.charAt(i) === ')') i++; return v; }
      if (s.charAt(i) === '-') { i++; return -factor(); }
      if (s.charAt(i) === '+') { i++; return factor(); }
      return num();
    }
    function term() {
      var v = factor();
      while (s.charAt(i) === '*' || s.charAt(i) === '/') {
        var op = s.charAt(i); i++;
        var r = factor();
        v = op === '*' ? v * r : v / r;
      }
      return v;
    }
    function expr() {
      var v = term();
      while (s.charAt(i) === '+' || s.charAt(i) === '-') {
        var op = s.charAt(i); i++;
        var r = term();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    var out = expr();
    return (i === s.length && isFinite(out)) ? out : NaN;
  }

  function quickParseAmount() {
    var note = $('qNote'), amt = $('qAmount');
    if (!note || !amt || amt.value) return false;
    var txt = String(note.value || '').trim();
    if (!txt) return false;
    /* 先试算式：既支持「午餐 12.5+8」，也支持整条只有「12.5+8+3」。
       表达式必须从「行首 / 空格 / 冒号」开始，且一路吃到底 —— 用懒匹配前缀的写法
       会在「(15+8)*2」上把「(」当成名字、把「15+8)*2」当成表达式，直接算错。 */
    var em = /(?:^|[\s：:])([¥￥]?[\d.(][\d.\s+\-*/×÷()]*)$/.exec(txt);
    if (em) {
      var ev = calcExpr(em[1]);
      if (isFinite(ev) && ev > 0) {
        var ename = txt.slice(0, em.index).trim().replace(/^[¥￥]\s*/, '').trim();
        note.value = ename;
        amt.value = ev.toFixed(2);
        toast('算好了：' + em[1].replace(/\s+/g, '') + ' = ' + fmtYuan(ev), 'info');
        return true;
      }
    }
    var m = /^(.+?)[\s：:]*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*$/.exec(txt);
    if (!m || !m[1].trim()) return false;
    var v = Number(m[2]);
    if (!isFinite(v) || v <= 0) return false;
    /* 「¥88」这种写法会把 ¥ 留在备注里，顺手去掉 */
    note.value = m[1].trim().replace(/^[¥￥]\s*/, '').trim();
    amt.value = v.toFixed(2);
    toast('已填金额 ' + fmtYuan(v), 'info');
    return true;
  }
  function submitQuick(e) {
    e.preventDefault();
    /* 点「保存这笔」时 blur 未必先到，这里兜底解析一次 */
    quickParseAmount();
    var err = $('qError');
    var msg = commitEntry({
      amount: $('qAmount') ? $('qAmount').value : '',
      date: $('qDate') ? $('qDate').value : '',
      type: quickType,
      category: $('qCategory') ? $('qCategory').value : '',
      sub: $('qSub') ? $('qSub').value : '',
      note: $('qNote') ? $('qNote').value : '',
      dupAck: quickDupAck
    });
    if (msg && msg.indexOf(DUP_FLAG) === 0) {
      quickDupAck = true;
      if (err) { err.textContent = dupHint(msg); err.hidden = false; err.classList.add('is-warn'); }
      return;
    }
    quickDupAck = false;
    if (err) err.classList.remove('is-warn');
    if (msg) { if (err) { err.textContent = msg; err.hidden = false; } return; }
    if (err) { err.hidden = true; err.textContent = ''; }
  }

  function fillCategoryOptions() {
    var sel = $('fCategory');
    if (!sel) return;
    var cats = state.entryType === 'income' ? INCOME_CATS : EXPENSE_CATS;
    var cur = sel.value, p = palette();
    sel.innerHTML = cats.map(function (c) {
      var col = catColor(p, c);
      return '<option value="' + esc(c) + '" data-c="' + col + '"' + optionPaint(p, col) + '>' + esc(c) + '</option>';
    }).join('');
    if (cats.indexOf(cur) !== -1) sel.value = cur;
    paintSelect(sel);
    fillSubOptions();
  }
  function fillSubOptions(preferred) {
    var sel = $('fSub');
    if (!sel) return;
    var cat = ($('fCategory') && $('fCategory').value) || (state.entryType === 'income' ? '收入' : '餐饮');
    var names = subCatNames(cat), p = palette(), base = catColor(p, cat);
    sel.innerHTML = '<option value="" data-c="' + base + '"' + optionPaint(p, base) + '>自动识别</option>' +
      names.map(function (n, i) {
        var step = names.length <= 1 ? .1 : (i / Math.max(1, names.length - 1)) * .5;
        var col = mixColor(base, p.surface, .1 + step * .45);
        return '<option value="' + esc(n) + '" data-c="' + col + '"' + optionPaint(p, col) + '>' + esc(n) + '</option>';
      }).join('');
    if (preferred && names.indexOf(preferred) !== -1) sel.value = preferred;
    paintSelect(sel);
    updateSubHint();
  }
  /* 子类留空时，实时回显"会被归到哪"——不选也能看见结果。
     没命中就说清兜底规则，不再假报一个「其它」。 */
  function updateSubHint() {
    var sel = $('fSub'), note = $('fSubNote');
    if (!sel || !note) return;
    if (sel.value) {
      note.textContent = '已手动指定';
      note.classList.remove('is-auto');
      return;
    }
    var cat = ($('fCategory') && $('fCategory').value) || '餐饮';
    var txt = (($('fNote') && $('fNote').value) || '').trim();
    var hit = txt ? guessSubHit(cat, txt) : '';
    note.textContent = hit
      ? ('将自动归入「' + hit + '」')
      : ('留空按内容归类，认不出记「' + guessSub(cat, '') + '」');
    note.classList.add('is-auto');
  }
  function setEntryType(t) {
    state.entryType = t === 'income' ? 'income' : 'expense';
    var box = $('typeToggle');
    if (box) {
      var bs = box.querySelectorAll('button[data-type]');
      for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('is-active', bs[i].dataset.type === state.entryType);
      /* 滑块靠 --seg-i 平移，和日历顶栏那几组分段控件同一套机制 */
      var idx = state.entryType === 'income' ? 1 : 0;
      box.dataset.active = String(idx);
      box.style.setProperty('--seg-i', String(idx));
      resetSegInd(box);
    }
    fillCategoryOptions();
    refreshSaveLabel();
  }
  /* v1.0.40：取消记一笔的输入记忆。
     上一笔的备注 / 分类 / 金额不再跟到下一笔；这里只留一个清道夫，
     把老版本写进 localStorage 的草稿删掉，免得升级后第一次打开还回填旧值。 */
  var ENTRY_DRAFT_KEY = 'qingzhang.entryDraft.v1';
  function clearEntryDraft() { try { localStorage.removeItem(ENTRY_DRAFT_KEY); } catch (e) {} }

  /* v1.0.91 · 编辑已有记录：只有真的改了，按钮才从「保存」换成「更新」。
     打开弹窗那一刻的样子拍成快照，之后每次输入拿当前值跟它比；逐字改回
     原样也算一致，按钮退回「保存」—— 文案跟着「会不会产生改动」走，
     而不是跟着「有没有碰过键盘」走。 */
  var editSnap = null;
  function entrySnapshot() {
    var note = $('fNote') ? String($('fNote').value || '').trim() : '';
    var cat = $('fCategory') ? $('fCategory').value : '';
    return {
      type: state.entryType,
      amount: round(Number($('fAmount') ? $('fAmount').value : 0) || 0),
      date: $('fDate') ? $('fDate').value : '',
      /* 内容为空时落库会被分类名顶替（commitEntry 里那行兜底），快照按同一口径比，
         否则一打开编辑弹窗就显示"已改过" */
      note: note || cat,
      category: cat,
      sub: $('fSub') ? $('fSub').value : ''
    };
  }
  function refreshSaveLabel() {
    var btn = $('modalSave');
    if (!btn) return;
    var dirty = false;
    if (editSnap) {
      var now = entrySnapshot();
      for (var k in editSnap) if (now[k] !== editSnap[k]) { dirty = true; break; }
    }
    var label = dirty ? '更新' : '保存';
    if (btn.textContent !== label) btn.textContent = label;
    btn.classList.toggle('is-dirty', dirty);
  }
  function openModal(record, prefillDate, mode) {
    /* 没连私有仓库就不给记账口子：写了也没地方去，还会在本机留痕 */
    if (LOCKED) { showLockGate(true); return; }
    /* 手机上记账浮层弹出前先收起筛选区，别让那一排按钮压在表单上 */
    collapseFiltersOnMobile();
    lastFocused = document.activeElement;
    state.editingId = record ? record.id : null;
    /* 先清空快照：下面回填字段时 setEntryType / setDateValue 都会顺手刷新按钮文案，
       拿上一笔的快照去比会闪一下「更新」 */
    editSnap = null;
    if ($('modalTitle')) $('modalTitle').textContent = record ? '编辑记录' : '记一笔';
    if ($('modalDesc')) $('modalDesc').textContent = record ? '修改后即时更新所有图表与统计。' : '记录一条新的收支流水';
    if ($('modalDelete')) $('modalDelete').hidden = !record;
    /* cell：从月历 / 周历格子弹出来的，用天页那套「内容在上、金额在下」的排布；
       default：侧栏「记一笔」，保持原来的顺序 */
    document.body.classList.toggle('modal-cell', mode === 'cell');
    if ($('modalChip')) $('modalChip').hidden = mode !== 'cell';
    modalCatManual = false;
    setEntryType(record ? record.type : 'expense');
    if ($('fAmount')) $('fAmount').value = record ? String(record.amount) : '';
    setDateValue(record ? record.date : (prefillDate || todayStr()));
    closeDp();
    if ($('fNote')) $('fNote').value = record ? record.note : '';
    var sel = $('fCategory');
    if (sel) {
      if (record) {
        var wanted = record.category;
        var found = false;
        for (var i = 0; i < sel.options.length; i++) if (sel.options[i].value === wanted) { sel.selectedIndex = i; found = true; break; }
        if (!found) { sel.add(new Option(wanted, wanted)); sel.value = wanted; }
      } else {
        sel.selectedIndex = 0;
      }
    }
    /* 只有显式存过子类的记录才回填选择；旧账留「自动识别」并实时显示推断结果 */
    fillSubOptions(record && record.subExplicit ? record.sub : '');
    /* 回填完才拍快照：之后每次输入都拿当前值跟它比，一致就还是「保存」 */
    editSnap = record ? entrySnapshot() : null;
    refreshSaveLabel();
    renderNoteSugs();
    if ($('formError')) { $('formError').hidden = true; $('formError').textContent = ''; }
    if (!record) clearEntryDraft();
    var back = $('modalBackdrop');
    if (back) { clearTimeout(modalCloseTimer); back.classList.remove('is-closing'); back.hidden = false; }
    setTimeout(function () {
      /* v1.0.99：默认落内容框。写「午餐 35」失焦/回车会自动把数字抽到金额栏，
         所以从内容起手更顺；金额框仍是想直接填数时点一下的事。 */
      var first = $('fNote') || $('fAmount');
      if (first) first.focus();
    }, 120);
  }
  var modalCloseTimer = 0;
  function closeModal(reason) {
    if (reason === 'esc' && !state.editingId) clearEntryDraft();
    dueSaveOnce = false;
    var back = $('modalBackdrop');
    closeDp();
    document.body.classList.remove('modal-cell');
    if (back && !back.hidden) {
      clearTimeout(modalCloseTimer);
      back.classList.add('is-closing');
      modalCloseTimer = setTimeout(function () {
        back.hidden = true;
        back.classList.remove('is-closing');
        modalCloseTimer = 0;
      }, 240);
    }
    state.editingId = null;
    editSnap = null;
    refreshSaveLabel();
    if ($('modalDelete')) $('modalDelete').hidden = true;
    if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
    lastFocused = null;
  }
  /* 记完之后「哪一笔是刚记的」必须一眼看见。
     分三步：先给记录打上 is-new 的身份证（重绘也不会丢），
     再确认那一行真的在当前视图里（不在就先把日历挪过去），
     最后把那一行滚到眼前。4.2 秒后自动摘牌，不留下永久高亮。 */
  function focusNewRecord(rec) {
    var sel = '.cal-item[data-id="' + rec.id + '"]';
    var el = document.querySelector(sel);
    if (!el) {
      var b = rangeBounds();
      var out = !(rec.date >= dateKey(b.from) && rec.date <= dateKey(b.to));
      if (out || state.scale === 'year') {
        var d = new Date(rec.date + 'T00:00:00');
        if (state.scale === 'year') { state.scale = 'month'; setScaleActive('month'); }
        setAnchor(d);
        renderBoard();
        renderCharts('calendar');
        el = document.querySelector(sel);
      }
    }
    if (!el) return;
    el.classList.add('is-new');
    try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    setTimeout(function () {
      if (el.classList.contains('is-new')) el.classList.remove('is-new');
    }, 4300);
  }

  /* 弹窗与天页内嵌表单共用的落库入口：校验、组装、存增量层、重绘。
     返回空串表示成功，否则返回可直接展示的错误文案。 */
  /* ---------------- 重复记账拦截 ----------------
     判重不看分类（分类可能被自动猜测改掉），只看「同一天 + 同金额 + 同名目」。
     名目做去空格、去大小写、去尾部标点的归一化，再允许一边包含另一边
     （「午餐」对「午餐 公司楼下」算同一笔，防止加了地点后缀就绕过）。
     命中不阻止保存，只让用户再确认一次 —— 重复买两份一样的东西是真实的。 */
  var DUP_FLAG = '\u0001dup\u0001';
  var quickDupAck = false, entryDupAck = false;
  function dupKey(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, '')
      .replace(/[，。、,.!！?？~～·\-—_]+$/g, '');
  }
  function looksDuplicate(rec) {
    var k = dupKey(rec.note);
    if (!k) return null;
    var hit = null;
    allRecords().forEach(function (r) {
      if (hit || r.type !== rec.type) return;
      if (r.date !== rec.date) return;
      if (Math.abs(r.amount - rec.amount) > 0.005) return;
      var rk = dupKey(r.note);
      if (!rk) return;
      if (rk === k || (k.length >= 2 && rk.indexOf(k) === 0) || (rk.length >= 2 && k.indexOf(rk) === 0)) hit = r;
    });
    return hit;
  }

  function commitEntry(v) {
    /* 编辑也要能撤销：金额、分类改错了能一眼退回去。快照必须在写入之前拍。 */
    var snapBefore = v.editingId ? snapshotStore() : '';
    var amount = Number(v.amount);
    if (!isFinite(amount) || amount <= 0) return '请输入大于 0 的金额。';
    if (!v.date || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) return '请选择有效日期。';
    var rawNote = String(v.note || '').trim();
    var rec = {
      id: v.editingId || ('u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7)),
      date: v.date, type: v.type === 'income' ? 'income' : 'expense',
      category: v.category || (v.type === 'income' ? '收入' : '娱乐'),
      note: rawNote,
      amount: round(amount)
    };
    /* 子类：选了就用选的，留空交给关键词匹配 */
    if (v.sub) { rec.sub = v.sub; rec.subExplicit = true; }
    if (!rec.note) rec.note = rec.category;
    /* 新记的这笔先查重；用户确认过（dupAck）就直接放行 */
    if (!v.editingId && !v.dupAck) {
      var dup = looksDuplicate(rec);
      if (dup) return DUP_FLAG + dup.note + '\u0001' + fmtYuan(dup.amount);
    }
    if (v.editingId) {
      state.store.edited[v.editingId] = rec;
      toast('已更新「' + rec.note + '」', 'info');
      /* 300ms 后再挂撤销条：弹窗还在退场，立刻显示会被遮罩压在下面。 */
      (function (snap, label, id) {
        setTimeout(function () { showUndo(label, snap, id); }, 300);
      })(snapBefore, '已修改「' + rec.note + '」 ' + fmtYuan(rec.amount), rec.id);
    } else {
      state.store.added.push(rec);
      /* 刚记的这笔带上身份证：接下来 4 秒内，它那一行会闪一下、亮一框 */
      state.newId = rec.id;
      state.newUntil = Date.now() + 4200;
      /* 正中那颗大字气泡，副标题把这一笔自己交代清楚：
         备注 · 分类/子类 · 日期 —— 存完抬头看一眼就知道记对了没有 */
      toast('已记下 ' + fmtYuan(rec.amount), 'success', {
        center: true, low: true,
        sub: [rec.note,
              rec.category + (rec.sub ? ' / ' + rec.sub : ''),
              rec.date].filter(Boolean).join('   ·   ')
      });
    }
    saveStore();
    renderAll();
    /* 补记的固定支出不定位到历史日期：留在今天，剩下的提醒才还在眼前。
       其余新增记录照旧闪一下并滚到它自己那一行。 */
    if (!v.editingId && !dueSaveOnce) focusNewRecord(rec);
    else if (v.editingId) {
      var edited = document.querySelector('.cal-item[data-id="' + rec.id + '"]');
      if (edited) { edited.classList.add('is-new'); setTimeout(function () { edited.classList.remove('is-new'); }, 3200); }
    }
    dueSaveOnce = false;
    return '';
  }
  function dupHint(msg) {
    var parts = String(msg).slice(DUP_FLAG.length).split('\u0001');
    return '今天已经有一笔「' + parts[0] + ' · ' + parts[1] + '」。没记错的话，再点一次保存就记下。';
  }
  function submitEntry(e) {
    e.preventDefault();
    var err = $('formError');
    var msg = commitEntry({
      editingId: state.editingId,
      amount: $('fAmount') ? $('fAmount').value : '',
      date: $('fDate') ? $('fDate').value : '',
      type: state.entryType,
      category: $('fCategory') ? $('fCategory').value : '',
      sub: $('fSub') ? $('fSub').value : '',
      note: $('fNote') ? $('fNote').value : '',
      dupAck: entryDupAck
    });
    if (msg && msg.indexOf(DUP_FLAG) === 0) {
      entryDupAck = true;
      if (err) { err.textContent = dupHint(msg); err.hidden = false; err.classList.add('is-warn'); }
      return;
    }
    entryDupAck = false;
    if (err) err.classList.remove('is-warn');
    if (msg) { if (err) { err.textContent = msg; err.hidden = false; } return; }
    closeModal();
  }

  /* ---------------- 弹窗：删除确认 ---------------- */
  var pendingConfirmCb = null;
  function resetConfirmText() {
    if ($('confirmTitle')) $('confirmTitle').textContent = '删除这条记录？';
    if ($('confirmDesc')) $('confirmDesc').textContent = '删除后 3 秒内可以撤销。';
    if ($('confirmOk')) $('confirmOk').textContent = '确认删除';
  }
  function openConfirm(id) {
    pendingConfirmCb = null;
    resetConfirmText();
    state.pendingDeleteId = id;
    var rec = allRecords().filter(function (r) { return r.id === id; })[0];
    if ($('confirmDesc') && rec) $('confirmDesc').textContent = rec.date + ' · ' + rec.note + ' · ' + fmtYuan(rec.amount) + '，删除后 3 秒内可以撤销。';
    var back = $('confirmBackdrop');
    if (back) back.hidden = false;
  }
  /* v1.22.0：确认框也服务别的删除（随笔），复用同一套弹窗样式与 Esc / Enter 交互 */
  function openConfirmCustom(title, desc, okText, cb) {
    state.pendingDeleteId = null;
    pendingConfirmCb = typeof cb === 'function' ? cb : null;
    if ($('confirmTitle')) $('confirmTitle').textContent = title || '确认操作？';
    if ($('confirmDesc')) $('confirmDesc').textContent = desc || '';
    if ($('confirmOk')) $('confirmOk').textContent = okText || '确认';
    var back = $('confirmBackdrop');
    if (back) back.hidden = false;
  }
  function closeConfirm() {
    var back = $('confirmBackdrop');
    if (back) back.hidden = true;
    state.pendingDeleteId = null;
    pendingConfirmCb = null;
    resetConfirmText();
  }

  /* ---------------- 撤销删除：底部悬浮条 + 3 秒倒计时 ---------------- */
  var undoStack = [], undoTimer = 0;   /* v1.0.40：保留最近 3 次删除 */
  function snapshotStore() {
    return JSON.stringify({
      added: state.store.added,
      edited: state.store.edited,
      deleted: state.store.deleted
    });
  }
  function hideUndo(keep) {
    clearTimeout(undoTimer);
    undoTimer = 0;
    var bar = $('undoBar');
    if (bar) {
      if (keep) { bar.hidden = true; bar.classList.remove('is-out'); undoStack = []; return; }
      bar.classList.add('is-out');
      setTimeout(function () { if (bar.classList.contains('is-out')) { bar.hidden = true; bar.classList.remove('is-out'); } }, 240);
    }
    undoStack = [];
  }
  /* 展示栈顶：一条倒计时归零后弹出它，下面还有就接着显示（重新给 3 秒） */
  function paintUndo() {
    var bar = $('undoBar'), txt = $('undoText'), prog = $('undoProg');
    var top = undoStack[undoStack.length - 1];
    if (!top) { hideUndo(); return; }
    if (bar) { bar.hidden = false; bar.classList.remove('is-out'); }
    if (txt) txt.textContent = top.label + (undoStack.length > 1 ? ' · 还可撤销 ' + (undoStack.length - 1) + ' 项' : '');
    if (prog) { prog.style.animation = 'none'; void prog.offsetWidth; prog.style.animation = ''; }
    clearTimeout(undoTimer);
    undoTimer = setTimeout(function () {
      undoStack.pop(); undoTimer = 0;
      if (undoStack.length) paintUndo(); else hideUndo();
    }, 3000);
  }
  function showUndo(label, snap, id) {
    undoStack.push({ label: label, snap: snap, id: id });
    if (undoStack.length > 3) undoStack.shift();
    paintUndo();
  }
  function doUndo() {
    var top = undoStack.pop();
    if (!top) return;
    var back = JSON.parse(top.snap);
    state.store.added = back.added;
    state.store.edited = back.edited;
    state.store.deleted = back.deleted;
    saveStore();
    renderAll();
    highlightRestored(top.id);
    toast('已恢复', 'success', { low: true });
    if (undoStack.length) paintUndo(); else hideUndo();
  }

  /* 撤销恢复：只亮这一条，不把整份快照里的其他记录一起点亮 */
  function highlightRestored(id) {
    if (!id) return;
    var row = document.querySelector('.cal-item[data-id="' + id + '"]') ||
      document.querySelector('[data-id="' + id + '"]');
    if (!row) return;
    row.classList.add('is-restored');
    setTimeout(function () { row.classList.remove('is-restored'); }, 1800);
  }

  /* ---------------- 粒子湮灭：删掉的那一行被左风向右吹散 ----------------
     行一消失，账就已经从数据里没了；留在屏幕上的是它的「灰」。
     v1.0.39 改了三件事：
       1) 风向 —— 以前是从中线向四周炸开（像爆），现在统一从左往右吹（像风）。
          每颗粒子起点往左偏一点，落点右移 70~320px，纵向按行高的 1.3 倍散开，
          末段再往上飘 20px，读起来就是「被一阵风带走」。
       2) 密度 —— 粒子数按面积算，从 30~72 提到 64~170；
          尺寸也分了大中小三档，密而不糊。
       3) 节奏 —— 时长 900~1460ms（以前 520~800），起步缓、中途加速、末端收尾，
          消散范围随之变大，眼睛来得及跟着看完。 */
  function dissolveNode(node, wait) {
    wait = wait || 0;   /* v1.0.41：弹窗先退场，粒子晚 0.3—0.5s 再起飞 */
    if (!node || !node.getBoundingClientRect) return false;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    var r = node.getBoundingClientRect();
    if (r.width < 6 || r.height < 4) return false;
    if (r.bottom < -40 || r.top > window.innerHeight + 40) return false;

    var p = palette();
    var cs = getComputedStyle(node);
    var nodeBg = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : p.surface2;
    var accent = (cs.getPropertyValue('--c') || '').trim() || p.primary;
    /* v1.0.40：粒子一律从这一行自己的颜色派生，不再混进全局蓝色 */
    var tints = [accent, accent, mixColor(accent, '#ffffff', .24), mixColor(accent, p.text, .18),
                 mixColor(accent, '#ffffff', .46), nodeBg];

    var layer = document.createElement('div');
    layer.className = 'dissolve-layer';
    if (wait) layer.style.animationDelay = wait + 'ms';
    layer.style.left = r.left + 'px';
    layer.style.top = r.top + 'px';
    layer.style.width = r.width + 'px';
    layer.style.height = r.height + 'px';

    var flash = document.createElement('i');
    flash.className = 'dissolve-flash';
    layer.appendChild(flash);

    var area = r.width * r.height;
    var count = Math.max(120, Math.min(320, Math.round(area / 165)));
    var spreadY = r.height * 1.3 + 96;      /* 纵向散开范围：比行高再多一截 */

    for (var i = 0; i < count; i++) {
      var dot = document.createElement('b');
      /* 三档粒径：细沙 / 碎屑 / 小块，混着撒才不像筛子 */
      var tier = Math.random();
      var size = tier < .62 ? .9 + Math.random() * 1.3 : (tier < .92 ? 2.1 + Math.random() * 1.4 : 3.5 + Math.random() * 1.8);
      var x = Math.random() * r.width;
      var y = Math.random() * r.height;
      dot.style.cssText = 'left:' + x.toFixed(1) + 'px;top:' + y.toFixed(1) + 'px;' +
        'width:' + size.toFixed(1) + 'px;height:' + size.toFixed(1) + 'px;' +
        'background:' + tints[(Math.random() * tints.length) | 0] + ';' +
        'border-radius:' + (Math.random() < .45 ? '50%' : '1.5px') + ';';
      layer.appendChild(dot);
      if (!dot.animate) { dot.style.opacity = '0'; continue; }

      /* 左 -> 右：起点再往左拽 4~14px（像被风先把灰压过去一点），
         落点全部在右侧；越靠右的粒子被吹得越远（风道效应） */
      var lane = x / Math.max(1, r.width);
      var dx = 70 + Math.random() * 150 + lane * (r.width * .55 + 90);
      var dy = (Math.random() - .5) * spreadY - 10 - Math.random() * 26;
      var dur = 900 + Math.random() * 560;
      dot.animate([
        { transform: 'translate3d(-' + (4 + Math.random() * 10).toFixed(1) + 'px,0,0) scale(1)', opacity: .96, offset: 0 },
        { transform: 'translate3d(' + (dx * .38).toFixed(1) + 'px,' + (dy * .42).toFixed(1) + 'px,0) scale(.82)', opacity: .78, offset: .42 },
        { transform: 'translate3d(' + (dx * .86).toFixed(1) + 'px,' + (dy * .9).toFixed(1) + 'px,0) scale(.34)', opacity: .34, offset: .82 },
        { transform: 'translate3d(' + dx.toFixed(1) + 'px,' + (dy - 6).toFixed(1) + 'px,0) scale(.05)', opacity: 0, offset: 1 }
      ], {
        duration: dur,
        delay: wait + Math.random() * 170,
        easing: 'cubic-bezier(.42,.06,.48,.94)',
        fill: 'forwards'
      });
    }
    document.body.appendChild(layer);
    setTimeout(function () { if (layer.parentNode) layer.parentNode.removeChild(layer); }, 1760 + wait);
    return true;
  }

  function confirmDelete() {
    if (pendingConfirmCb) {
      var cb = pendingConfirmCb;
      pendingConfirmCb = null;
      closeConfirm();
      try { cb(); } catch (e) {}
      return;
    }
    var id = state.pendingDeleteId;
    if (!id) return;
    var snap = snapshotStore();
    var rec = allRecords().filter(function (r) { return r.id === id; })[0] || {};
    var label = '已删除「' + (rec.note || rec.category || '这条记录') + '」 ' + fmtYuan(Math.abs(Number(rec.amount) || 0));
    /* 先抓 DOM 再动数据：renderAll 一跑，那一行就没了，粒子得从它还活着的位置起飞 */
    var node = document.querySelector('.cal-item[data-id="' + id + '"]') ||
      document.querySelector('[data-id="' + id + '"]');
    dissolveNode(node, 100);

    if (state.store.deleted.indexOf(id) === -1) state.store.deleted.push(id);
    state.store.added = state.store.added.filter(function (r) { return r.id !== id; });
    if (state.store.edited[id]) delete state.store.edited[id];
    saveStore();
    closeConfirm();
    closeModal();
    renderAll();
    showUndo(label, snap, id);
  }

  /* ---------------- 备份 / 导出 菜单 ---------------- */
  var exportMenu = null;
  function closeExportMenu() {
    if (exportMenu) exportMenu.hidden = true;
    var eb = $('exportBtn');
    if (eb) eb.setAttribute('aria-expanded', 'false');
  }
  function bindExportMenu() {
    exportMenu = $('exportMenu');
    var btn = $('exportBtn');
    if (btn) btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (!exportMenu) return;
      if (!exportMenu.hidden) { closeExportMenu(); return; }
      exportMenu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      /* 定位：贴着按钮下沿、右对齐；下面放不开就翻到上面 */
      var r = btn.getBoundingClientRect();
      var w = exportMenu.offsetWidth, h = exportMenu.offsetHeight;
      var left = Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8));
      var top = r.bottom + 6;
      if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
      exportMenu.style.left = Math.round(left) + 'px';
      exportMenu.style.top = Math.round(top) + 'px';
      exportMenu.style.setProperty('--cm-ox', Math.round(r.right - left - 16) + 'px');
      exportMenu.style.setProperty('--cm-oy', '10px');
      var first = exportMenu.querySelector('button');
      if (first) first.focus();
    });
    if (!exportMenu) return;
    exportMenu.addEventListener('click', function (e) {
      var it = e.target.closest ? e.target.closest('button[data-exp]') : null;
      if (!it) return;
      closeExportMenu();
      if (it.getAttribute('data-exp') === 'csv') exportCsv();
      else takeSnapshot(false);
    });
    document.addEventListener('click', function (e) {
      if (!exportMenu || exportMenu.hidden) return;
      if (exportMenu.contains(e.target)) return;
      if (e.target.closest && e.target.closest('#exportBtn')) return;
      closeExportMenu();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeExportMenu(); });
  }

  /* ---------------- 导出 CSV ---------------- */
  function csvCell(s) { return '"' + String(s === null || s === undefined ? '' : s).replace(/"/g, '""') + '"'; }
  function exportCsv() {
    /* v1.12.9：以前这里走 boardRecords()，即「当前范围 × 当前筛选」。
       默认落在"今天"的天视图时点一下只导出 1 条，而按钮写的是「导出」——
       这是把"备份"误解成"导出一屏"。现在固定导出全部记录，
       筛选只影响屏幕，不影响备份。 */
    var rows = sortedDesc(allRecords());
    if (!rows.length) { toast('还没有可导出的记录', 'warn'); return; }
    var lines = ['日期,分类,子类,子类来源,项目备注,类型,金额'];
    rows.forEach(function (r) {
      /* 子类一列本来就在；这一列补上它是手选还是关键词自动认的，导出后能分清脏数据 */
      var subFrom = r.subExplicit ? '手选' : (r.sub ? '自动' : '—');
      lines.push([csvCell(r.date), csvCell(r.category), csvCell(r.sub), csvCell(subFrom), csvCell(r.note), r.type === 'income' ? '收入' : '支出', r.amount.toFixed(2)].join(','));
    });
    var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '轻账_全部_' + todayStr() + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    /* CSV 只供 Excel 看，导不回来：不算"备份过一次"，计时交给完整备份去重置 */
    toast('已导出全部 ' + rows.length + ' 条记录', 'success');
  }

  function takeSnapshot(silent) {
    if (LOCKED) return;
    /* 只导 state.store 的话，文件里只有「增量」（新增 / 修改 / 删除），
       基础账单在私有仓库的种子数据里 —— 换台机器导入就只剩几条改动。
       把 allRecords() 摊平成完整列表一起写进去，这份文件才是自包含的。 */
    var all = allRecords().map(function (r) {
      return { id: r.id, date: r.date, type: r.type, category: r.category,
               sub: r.sub || '', note: r.note, amount: r.amount };
    });
    var payload = {
      app: '轻账', version: 'v' + ASSET_V, exportedAt: new Date().toISOString(),
      count: all.length, records: all,
      store: state.store, layout: state.layout,
      theme: state.theme, catColors: state.catColors || {}
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '轻账_完整备份_' + todayStr() + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    try { localStorage.setItem(SNAP_KEY, String(Date.now())); } catch (e) { /* noop */ }
    /* 真正能还原的那一份，才配重置「多久没备份了」的计时 */
    try { localStorage.setItem(BACKUP_KEY, String(Date.now())); } catch (e) { /* noop */ }
    if (!silent) toast('完整备份已下载 · 共 ' + all.length + ' 条', 'success');
  }
  function checkAutoSnapshot() {
    var last = 0;
    try { last = Number(localStorage.getItem(SNAP_KEY)) || 0; } catch (e) { /* noop */ }
    var now = Date.now();
    if (!last) { try { localStorage.setItem(SNAP_KEY, String(now)); } catch (e) {} return; }
    if (now - last < SNAP_DAYS * 864e5) return;
    takeSnapshot(true);
    toast('距上次快照已过 ' + SNAP_DAYS + ' 天，已自动下载一份 JSON', 'info', { ms: 5000 });
  }

  /* v1.8.5：超过 30 天没导出过，就轻提示一次（同一条提醒 7 天内不重复）。
     账本全在 localStorage 里，浏览器清一次缓存就没了 —— 这句提醒比任何
     "稳健性"都实在。没有记录、门禁未过、或本来就不在记账页时不打扰。 */
  function maybeBackupTip() {
    if (LOCKED) return;
    if (!allRecords().length) return;
    var last = 0, tip = 0;
    try { last = Number(localStorage.getItem(BACKUP_KEY)) || 0; tip = Number(localStorage.getItem(BACKUP_TIP_KEY)) || 0; } catch (e) { /* noop */ }
    var now = Date.now(), DAY = 864e5;
    if (last && now - last < 30 * DAY) return;
    if (tip && now - tip < 7 * DAY) return;
    try { localStorage.setItem(BACKUP_TIP_KEY, String(now)); } catch (e) { /* noop */ }
    var days = last ? Math.floor((now - last) / DAY) : 0;
    toast(last ? '账本已经 ' + days + ' 天没备份了，点右上「备份」存一份完整备份'
      : '账本还没备份过，点右上「备份」存一份完整备份更稳当',
      'info', { ms: 6500 });
  }

  /* ---------------- 事件绑定 ---------------- */
  function buildSelectOptions() {
    var chips = $('catChips');
    if (chips) {
      chips.innerHTML = '<button type="button" class="chip is-active" data-cat="all">全部分类</button>' +
        ALL_CATS.map(function (c) { return '<button type="button" class="chip" data-cat="' + esc(c) + '">' + esc(c) + '</button>'; }).join('');
    }
  }
  function syncChips() {
    var box = $('catChips');
    if (!box) return;
    var bs = box.querySelectorAll('button[data-cat]');
    for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('is-active', bs[i].dataset.cat === state.filters.category);
  }

  function applyTheme(t, mode) {
    state.theme = t;
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* noop */ }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#0d121c' : '#f5f7fa');
    var root = document.documentElement;
    root.setAttribute('data-theme', t);
    /* v1.8.5：两颗主题按钮是「按下态」语义，读屏要知道现在是不是深色 */
    ['themeBtn', 'themeBtnM'].forEach(function (id) {
      var b = $(id);
      if (b) b.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
    });
    /* v1.9.0：mode='theme' 时不再在这里重绘图表 —— 8 张图同步 setOption 要
       七八十毫秒，点击后先卡一下才开始变色，体感就是「慢」。改成交给补间
       结束再统一 update（颜色仍是渐变，只是晚 150ms 跟上）。 */
    if (!mode) renderCharts(state.view, 'instant');
    /* 让 iframe 同一帧换色；子页自己会 repaint 行底色与图表 */
    var f = $('cubeFrame');
    if (f && f.contentWindow) { try { f.contentWindow.postMessage({ __ledgerTheme: t }, '*'); } catch (e) {} }
  }

  /* 就地更新内联分类色里的 --ink（文字墨色随主题深浅变化）。
     v1.0.106：以前靠 renderCatBar / renderBoard 整段重建 DOM 来刷新这些值 ——
     重建的节点没有过渡起点，正是「各板块单独跳色」的根因。现在只改内联变量，
     DOM 节点原地不动，CSS transition 让文字色和底色一起平滑过渡。 */
  function repaintThemeInk() {
    var p = palette();
    var dark = document.documentElement.getAttribute('data-theme') === 'dark';
    var nodes = document.querySelectorAll('[style*="--c:"]');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      var c = (n.style.getPropertyValue('--c') || '').trim();
      if (!c) continue;
      /* 与 palette().adapt 同一口径：深色底上很暗的分类色提亮半档，色相不变 */
      var cc = (dark && lum(c) < .26) ? mixColor(c, '#ffffff', .48) : c;
      n.style.setProperty('--c', cc);
      n.style.setProperty('--ink', catInk(p, cc));
    }
  }

  /* 分类下拉的底色 / 字色是 paintSelect 写死的内联值（在当时的主题下算好的），
     换肤时没人重算 —— 深色下这几枚仍顶着浅色底，要等用户点一次下拉才「恢复正常」。
     v1.9.0：换完主题就地重刷一遍，trigger 上的颜色由 UISelect.syncAll 同步。 */
  function repaintPaintedSelects() {
    var sels = document.querySelectorAll('select');
    for (var i = 0; i < sels.length; i++) {
      if (!sels[i].querySelector('option[data-c]')) continue;
      paintSelect(sels[i]);
    }
  }

  /* 换肤：柔和补间，DOM 原地不重建。
     v1.0.99 的整页遮罩盖住→换色→揭开会「闪一下」刺眼；v1.0.98 的逐元素补间
     又因为 JS 重建 DOM 导致图表/筛选条瞬间跳色。这次两者取长：
       1) 挂 .theme-morph 给全站统一 260ms 颜色补间；
       2) 只切 data-theme，不重建任何列表/卡片节点；
       3) 内联 --ink 就地改写；canvas 图表用 ECharts update 动画补间颜色。 */
  /* ===== v1.12.0 · 深浅切换：圆形揭示（View Transitions 主路径） =====
     以点击点为圆心做带羽化边缘的圆形扫过：浅→深收缩、深→浅扩散。
     三层降级：VT+@property 羽化遮罩 → 无 @property 硬圆 clip（只扩散）→
     CSS 变量插值 .theme-anim → 逐元素 .theme-fade。
     reduced-motion 只把时长压到 280ms，绝不关成硬切。 */
  var THEME_MS = 900, THEME_MS_QUICK = 280;
  var THEME_PREF_KEY = 'qingzhang.theme.v2';
  var deferCharts = false;
  function sysDark() { return !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches); }
  function themePref() {
    try { var p = localStorage.getItem(THEME_PREF_KEY); if (p === 'auto' || p === 'light' || p === 'dark') return p; } catch (e) { }
    try {
      var old = localStorage.getItem(THEME_KEY);
      if (old === 'light' || old === 'dark') { localStorage.setItem(THEME_PREF_KEY, old); return old; }
    } catch (e) { }
    return 'auto';
  }
  function effectiveTheme() {
    var p = themePref();
    return (p === 'light' || p === 'dark') ? p : (sysDark() ? 'dark' : 'light');
  }
  function prefersReduce() { return !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); }
  function themeMs() { return prefersReduce() ? THEME_MS_QUICK : THEME_MS; }
  var varAnimOK = null;
  function canAnimateVars() {
    if (varAnimOK !== null) return varAnimOK;
    try { varAnimOK = !!(window.CSS && typeof window.CSS.registerProperty === 'function'); }
    catch (e) { varAnimOK = false; }
    return varAnimOK;
  }
  function captureCanvases() {
    var list = [];
    document.querySelectorAll('canvas').forEach(function (cv) {
      var w = cv.width, h = cv.height;
      if (!w || !h) return;
      var r = cv.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) return;
      try {
        var g = document.createElement('canvas');
        g.width = w; g.height = h;
        var cx = g.getContext('2d');
        cx.drawImage(cv, 0, 0);
        try {
          var im = cx.getImageData(0, 0, w, h), d = im.data;
          for (var i = 0; i < d.length; i += 4) {
            if (!d[i + 3]) continue;
            var rr = d[i], gg = d[i + 1], bb = d[i + 2];
            var mx = rr > gg ? (rr > bb ? rr : bb) : (gg > bb ? gg : bb);
            var mn = rr < gg ? (rr < bb ? rr : bb) : (gg < bb ? gg : bb);
            if (mx - mn < 34 || (mx > 196 && mn > 168)) d[i + 3] = 0;
          }
          cx.putImageData(im, 0, 0);
        } catch (e2) { }
        list.push({ ghost: g, cv: cv });
      } catch (e) { }
    });
    return list;
  }
  function crossFadeCharts(dur) {
    var old = captureCanvases();
    var all = Array.prototype.slice.call(document.querySelectorAll('canvas'));
    var snap = old.map(function (o) { return { g: o.ghost, i: all.indexOf(o.cv) }; })
      .filter(function (o) { return o.i >= 0; });
    try { renderCharts(state.view, 'theme'); } catch (e) { return; }
    if (!snap.length) return;
    snap.forEach(function (s) {
      var cv = all[s.i];
      if (!cv || !cv.parentNode) return;
      var par = cv.parentNode;
      var cr = cv.getBoundingClientRect(), pr = par.getBoundingClientRect();
      if (cr.width < 4 || cr.height < 4) return;
      var g = s.g;
      g.className = 'theme-ghost';
      g.style.cssText = 'position:absolute;pointer-events:none;z-index:6;opacity:1;' +
        'left:' + (cr.left - pr.left + par.scrollLeft) + 'px;top:' + (cr.top - pr.top + par.scrollTop) + 'px;' +
        'width:' + cr.width + 'px;height:' + cr.height + 'px;' +
        'transition-property:opacity;transition-timing-function:linear;transition-duration:' + dur + 'ms';
      if (getComputedStyle(par).position === 'static') par.style.position = 'relative';
      par.appendChild(g);
      requestAnimationFrame(function () { g.style.opacity = '0'; });
      setTimeout(function () { if (g.parentNode) g.parentNode.removeChild(g); }, dur + 60);
    });
  }
  var lastPointer = null;
  document.addEventListener('pointerdown', function (e) {
    if (e.clientX > 0 || e.clientY > 0) lastPointer = { x: e.clientX, y: e.clientY };
  }, true);
  function revealOrigin(hint) {
    if (hint && typeof hint === 'object' && hint.x > 0 && hint.y > 0) return hint;
    if (hint !== 'center' && lastPointer) return lastPointer;
    var btn = $('themeBtn') || $('themeBtnM');
    if (btn) { var r = btn.getBoundingClientRect(); if (r.width) return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  }
  /* v1.12.4：View Transitions 活跃期间 Chrome 会把整页命中测试收走 ——
     elementFromPoint 变成 html、click 的 target 也变成 html，主题按钮在动画
     那约 1 秒里连点没反应。CSS 给 ::view-transition 设 pointer-events:none
     压不住这个行为（实测），所以在捕获阶段把「落在主题按钮矩形内、却没落到
     按钮上」的那一下转发给按钮，复用原有点击处理，连点即刻生效。 */
  document.addEventListener('click', function (e) {
    if (!document.documentElement.classList.contains('theme-switching')) return;
    var ids = ['themeBtn', 'themeBtnM'];
    for (var i = 0; i < ids.length; i++) {
      var b = document.getElementById(ids[i]);
      if (!b) continue;
      var r = b.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      if (e.clientX < r.left || e.clientX > r.right ||
          e.clientY < r.top || e.clientY > r.bottom) continue;
      if (b === e.target || (e.target && b.contains(e.target))) return;
      b.click();
      return;
    }
  }, true);
  var revealSeq = 0;
  function clearReveal(seq) {
    if (seq != null && seq !== revealSeq) return;
    var r = document.documentElement;
    ['--reveal-r', '--reveal-x', '--reveal-y', '--reveal-max', '--reveal-feather'].forEach(function (k) {
      try { r.style.removeProperty(k); } catch (e) { }
    });
    r.classList.remove('theme-reveal-clip', 'theme-reveal-contract', 'theme-switching');
    try { r.style.removeProperty('--theme-dur'); } catch (e) { }
  }
  function circleReveal(next, apply, o, ms) {
    /* v1.12.4：连点先把上一轮完整收尾 —— cancel 旧 WAAPI、清旧兜底 timer、
       复位 --reveal-* 与 theme-switching。否则两个动画会抢同一个 --reveal-r，
       旧轮的 finish 还会误清新一轮的状态。随后新 startViewTransition 会自动
       skip 旧 VT，圆形揭示以这次的点击点重新开始。 */
    if (circleReveal._prev) { try { circleReveal._prev(); } catch (e) { } circleReveal._prev = null; }
    var root = document.documentElement;
    var seq = ++revealSeq;
    var W = window.innerWidth, H = window.innerHeight;
    var R = Math.hypot(Math.max(o.x, W - o.x), Math.max(o.y, H - o.y)) + 48;
    var contract = root.getAttribute('data-theme') !== 'dark' && next === 'dark';
    var maskOK = canAnimateVars();
    if (!maskOK && contract) return false;
    try {
      root.style.setProperty('--reveal-x', o.x + 'px');
      root.style.setProperty('--reveal-y', o.y + 'px');
      root.style.setProperty('--reveal-r', (contract ? R : 1) + 'px');
    } catch (e) { }
    root.classList.toggle('theme-reveal-contract', contract);
    root.classList.add('theme-switching');
    deferCharts = true;
    var vt;
    try { vt = document.startViewTransition(function () { apply(); }); }
    catch (e) { deferCharts = false; clearReveal(seq); return false; }

    /* ★ 与 cuber-statistics 同款：WAAPI 动画 --reveal-r 自定义属性，
       配合 CSS 的径向羽化遮罩做圆形揭示（56px 羽化边缘，不是硬圆）。
       扩散（深→浅）：new 层圆 1px→R；收缩（浅→深）：old 层圆 R→1px。 */
    var r0 = contract ? R : 1, r1 = contract ? 1 : R;
    var kf = [{ '--reveal-r': r0 + 'px' }, { '--reveal-r': r1 + 'px' }];
    /* 羽化遮罩动画的宿主伪元素：扩散扫 new 层、收缩扫 old 层 */
    var pseudo = contract ? '::view-transition-old(root)' : '::view-transition-new(root)';
    var anim = null, timer = 0, cleaned = false;
    function finish() {
      if (cleaned) return;
      cleaned = true;
      if (anim) { try { anim.cancel(); } catch (e) { } anim = null; }
      if (timer) { clearTimeout(timer); timer = 0; }
      /* 强制拆掉全屏快照层，否则过渡一卡住整页（含魔方工作台）都点不了 */
      if (vt && vt.skipTransition) { try { vt.skipTransition(); } catch (e) { } }
      /* 已被新一轮接管：只清自己的动画/timer，别动 deferCharts、class 和新兜底 */
      if (seq !== revealSeq) return;
      deferCharts = false;
      clearReveal(seq);
      clearTimeout(switchTheme._t3);
      if (circleReveal._prev === finish) circleReveal._prev = null;
      /* 不再 ghost 淡出：apply() 已同步重绘，新快照就是新配色 */
    }
    circleReveal._prev = finish;
    vt.ready.then(function () {
      if (seq !== revealSeq || cleaned) return;
      try {
        anim = root.animate(kf, { duration: ms, easing: 'cubic-bezier(.22,.61,.36,1)',
          fill: 'forwards', pseudoElement: pseudo });
      } catch (e) { }
      timer = setTimeout(finish, ms + 60);
    }).catch(function () { finish(); });
    vt.finished.then(function () { /* 不提前收尾：它不等 clip-path WAAPI */ }).catch(function () { });
    /* 硬兜底：rAF/VT 卡住或页面隐藏时强制收尾，保证覆盖层一定消失 */
    switchTheme._t3 = setTimeout(finish, ms + 500);
    return true;
  }

  function switchTheme(next, animate, origin) {
    var root = document.documentElement;
    var cur = root.getAttribute('data-theme');
    if (cur === next && !animate) return;
    var apply = function () {
      applyTheme(next, 'theme');
      repaintThemeInk(); repaintPaintedSelects(); repaintYearBoard(); cubePing();
      /* v1.12.3：快照回调里同步重绘图表，让新主题快照拍到新配色；
         此前 defer 让快照停在旧色，结束后才重绘，消费日历慢一拍。 */
      try { renderCharts(state.view, 'theme'); } catch (e) { }
      try { localStorage.setItem(THEME_KEY, next); } catch (e) { }
    };
    if (animate === false) { commitTheme(next); return; }
    clearTimeout(switchTheme._t); clearTimeout(switchTheme._t2); clearTimeout(switchTheme._t3);
    var ms = themeMs();
    try { root.style.setProperty('--theme-dur', ms + 'ms'); } catch (e) { }
    if (cur !== next && typeof document.startViewTransition === 'function' &&
        circleReveal(next, apply, revealOrigin(origin), ms)) return;
    var cls = canAnimateVars() ? 'theme-anim' : 'theme-fade';
    root.classList.remove('theme-anim', 'theme-fade');
    void root.offsetWidth;
    apply();
    switchTheme._t = setTimeout(function () { crossFadeCharts(Math.max(240, Math.round(ms * 0.75))); }, Math.round(ms * 0.5));
    switchTheme._t2 = setTimeout(function () { root.classList.remove(cls); root.style.removeProperty('--theme-dur'); }, ms + 40);
  }
  function setTheme(t) {
    try { localStorage.setItem(THEME_PREF_KEY, t); } catch (e) { }
    switchTheme(t, true);
  }
  function setThemePref(p) {
    if (p !== 'auto' && p !== 'light' && p !== 'dark') return;
    try { localStorage.setItem(THEME_PREF_KEY, p); } catch (e) { }
    switchTheme(effectiveTheme(), true);
  }

  /* 无动画路径：初始化、reduced-motion、配色面板关闭时仍走一次性到位 */
  function commitTheme(t) {
    applyTheme(t, false);
    renderCatBar(palette());
    refreshAfterColor();
    repaintPaintedSelects();
    repaintYearBoard();
    cubePing();
  }

  /* 配色自定义的读写口子，条目定义在 CAT_COLOR_DEFS */
  function bindColorPanel() {
    var btn = $('colorBtn'), pop = $('colorPop');
    if (!btn || !pop) return;
    btn.addEventListener('click', function () {
      var open = pop.hasAttribute('hidden');
      if (open) { pop.removeAttribute('hidden'); requestAnimationFrame(function () { pop.classList.add('is-open'); }); }
      else { closeColorPanel(); }
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    if ($('cpClose')) $('cpClose').addEventListener('click', closeColorPanel);
    if ($('cpReset')) $('cpReset').addEventListener('click', function () {
      state.catColors = {};
      try { localStorage.removeItem(CATCOLOR_KEY); } catch (e) { /* noop */ }
      applyCatColors();
      buildColorRows();
      refreshAfterColor();
      toast('配色已恢复默认', 'info');
    });
    buildColorRows();
  }
  function closeColorPanel() {
    var pop = $('colorPop'), btn = $('colorBtn');
    if (!pop) return;
    pop.classList.remove('is-open');
    setTimeout(function () { if (!pop.classList.contains('is-open')) pop.setAttribute('hidden', ''); }, 200);
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  /* ---------------- 工资与五险一金 ----------------
     一张可改的计算表：基数、工资、每项比例都是输入框，缴费金额跟着算，
     改完全部落在 localStorage（qingzhang.pay.v1）。右边是报销台账，
     一条一条加、一条一条删，顶部给合计。 */
  var PAY_KEY = 'qingzhang.pay.v1';
  var pay = null;
  /* 出厂数字全部来自 2026 年 10 月工资条（上海口径）：
     应发 = 基本工资 6,400 + 交通津贴 550 = 6,950
     五险一金个人 1,653.03 + 个税 8.91 + 工会费 32.00 = 1,693.94
     实发 5,256.06 —— 三组数字首尾闭合，不再靠「差距」这个补丁去凑。
     v:2 是结构版本号，用来把旧版（perf / gap）数据平滑搬过来。 */
  function payDefaults() {
    return {
      v: 2,
      base: 8476.51, wage: 6400, subsidy: 550, tax: 8.91, unionFee: 32,
      rows: [
        { name: '养老保险', p: 8, c: 16, r: 'cent' },
        { name: '医疗保险', p: 2, c: 9, r: 'cent' },
        { name: '失业保险', p: 0.5, c: 0.5, r: 'cent' },
        { name: '住房公积金', p: 7, c: 7, r: 'yuan' },
        { name: '补充公积金', p: 2, c: 2, r: 'yuan' }
      ],
      reimb: []
    };
  }
  /* 取整口径：社保按分记账，公积金按「元以下四舍五入」。
     这就是医保 169.5302 记 169.53、补充公积金同一个数记 170 的原因。 */
  function payRound(v, mode) {
    return mode === 'yuan' ? Math.round(v) : Math.round(v * 100) / 100;
  }
  /* 把一份（可能缺字段的）pay 洗成能直接渲染的形状：缺的用出厂值补，
     rows 空着就回落到五行，金额 / 日期不合规的条目丢掉。 */
  function payOrDefaults(o) {
    var d = payDefaults();
    if (!o || typeof o !== 'object') return d;
    var isV2 = Number(o.v) === 2;
    /* 老版只存了 base / wage / perf / subsidy / gap：perf 从来没参与过计算，
       gap 是当年「对不上的差额」，现已查明是工会费。这两项直接作废，
       金额字段只搬 base / wage / subsidy —— 用户改过的值要留住。 */
    ['base', 'wage', 'subsidy'].forEach(function (k) {
      var v = Number(o[k]);
      /* 旧版出厂基数写的是四舍五入的 8477，不是用户改的，换成工资条上的 8476.51 */
      if (!isFinite(v)) return;
      if (k === 'base' && !isV2 && v === 8477) return;
      d[k] = v;
    });
    if (isV2) {
      ['tax', 'unionFee'].forEach(function (k) {
        var v = Number(o[k]);
        if (isFinite(v)) d[k] = v;
      });
    }
    /* 旧版那五行比例本身是错的（养老单位 0%、医保单位 8.08%），
       与其搬过来不如整组换成工资条核定的口径 —— 只在 v:2 时沿用用户的自定义 */
    if (isV2 && Array.isArray(o.rows) && o.rows.length) {
      var rows = o.rows.filter(function (r) { return r && r.name; }).map(function (r) {
        var name = String(r.name).slice(0, 24);
        return {
          name: name,
          p: Math.max(0, Math.min(100, Number(r.p) || 0)),
          c: Math.max(0, Math.min(100, Number(r.c) || 0)),
          r: r.r === 'yuan' || r.r === 'cent' ? r.r : (/公积金/.test(name) ? 'yuan' : 'cent')
        };
      });
      if (rows.length) d.rows = rows;
    }
    if (Array.isArray(o.reimb)) {
      d.reimb = o.reimb.filter(function (r) { return r && isFinite(Number(r.amount)) && Number(r.amount) > 0; }).map(function (r) {
        return { id: String(r.id || ''), note: String(r.note || ''), amount: round(r.amount), date: String(r.date || '') };
      });
      d.reimb.sort(function (a, b) { return a.date === b.date ? 0 : (a.date < b.date ? 1 : -1); });
    }
    return d;
  }
  /* 数据从哪来：① store（云端 / 上次落盘）优先；② 老版本只存 localStorage，
     读出来当场接管，之后跟着云同步一起走 —— 一次性的搬家。
     门禁没过就没有 ① 也没有 ②：社保、报销一并归零，页面上不出现任何数字。 */
  function loadPay() {
    if (LOCKED) { pay = payOrDefaults(null); return; }
    var src = (state.store && state.store.pay) ? cleanPay(state.store.pay) : null;
    var fromLocal = false;
    if (!src) {
      try {
        var raw = JSON.parse(localStorage.getItem(PAY_KEY));
        if (raw && typeof raw === 'object') { src = raw; fromLocal = true; }
      } catch (e) { /* 坏数据就退回默认 */ }
    }
    pay = payOrDefaults(src);
    if (fromLocal) savePay();          /* 搬家：写进 store，下一次同步就带上云 */
  }
  /* 只写 store（→ 密屉）。明文那份不再落盘。 */
  function savePay() {
    if (LOCKED) return;
    try { localStorage.removeItem(PAY_KEY); } catch (e) { /* noop */ }
    if (!state.store) return;
    state.store.pay = cleanPay({
      v: 2,
      base: pay.base, wage: pay.wage, subsidy: pay.subsidy,
      tax: pay.tax, unionFee: pay.unionFee,
      rows: pay.rows, reimb: pay.reimb
    });
    saveStore();
  }
  function payVal(id, fallback) {
    var el = $(id);
    var v = el ? Number(el.value) : NaN;
    return isFinite(v) ? v : (fallback || 0);
  }
  function buildPayRows() {
    var box = $('payRows');
    if (!box) return;
    /* 五行五险一金 —— 比例可改；单位比例是上海 2026 口径
       （养老 16% / 医疗 9% 含生育 / 失业 0.5% / 公积金 7% + 补充 2%）。
       下面两条是代扣项：个税走累计预扣、工会费按工资 5‰，都没有「单位比例」。 */
    var html = pay.rows.map(function (r, i) {
      return '<tr data-row="' + i + '">' +
        '<th>' + esc(r.name) + '</th>' +
        /* 比例格里再包一层：td 一旦改成 flex 就不再是表格单元格，列宽会塌 */
        '<td class="pay-rate-cell"><div class="pay-rate">' +
        '<label><input type="number" data-i="' + i + '" data-k="p" step="0.01" min="0" max="100" value="' + r.p + '" aria-label="' + esc(r.name) + '个人比例"><i>%</i></label>' +
        '<label><input type="number" data-i="' + i + '" data-k="c" step="0.01" min="0" max="100" value="' + r.c + '" aria-label="' + esc(r.name) + '单位比例"><i>%</i></label>' +
        '</div></td>' +
        '<td class="pay-ip" data-cell="ip">—</td>' +
        '<td class="pay-ic" data-cell="ic">—</td>' +
        '<td class="pay-sum" data-cell="sum">—</td>' +
        '</tr>';
    }).join('');

    html +=
      '<tr class="pay-sub"><th>五险一金</th>' +
        '<td class="pay-rate-cell" data-cell="rateSum">—</td>' +
        '<td data-cell="subIp">—</td><td data-cell="subIc">—</td><td data-cell="subSum">—</td></tr>' +
      '<tr class="pay-extra"><th>个人所得税</th>' +
        '<td class="pay-rate-cell"><i class="pay-tag">累计预扣</i></td>' +
        '<td data-cell="taxIp">—</td><td class="pay-nil">—</td><td class="pay-nil">—</td></tr>' +
      '<tr class="pay-extra"><th>工会会费</th>' +
        '<td class="pay-rate-cell"><i class="pay-tag">工资 5‰</i></td>' +
        '<td data-cell="unionIp">—</td><td class="pay-nil">—</td><td class="pay-nil">—</td></tr>' +
      '<tr class="pay-total"><th>扣除合计</th>' +
        '<td class="pay-rate-cell" data-cell="totalRate">—</td>' +
        '<td data-cell="totalIp">—</td><td class="pay-nil">—</td><td class="pay-nil">—</td></tr>';

    box.innerHTML = html;
  }
  function payFillInputs() {
    if ($('payBase')) $('payBase').value = pay.base;
    if ($('payWage')) $('payWage').value = pay.wage;
    if ($('paySubsidy')) $('paySubsidy').value = pay.subsidy;
    if ($('payTax')) $('payTax').value = pay.tax;
    if ($('payUnion')) $('payUnion').value = pay.unionFee;
  }
  /* 只刷数字格，不重建 DOM —— 边打字边算，焦点不会被抢走 */
  /* v1.11.4 #13：缴费基数 / 工资 / 扣款三处数字互相校验。
     社保按上年度月均核定，本来就常高于当月应发，所以只拦「离谱」的差距，
     一般性的高低差仍由 #payNote 解释，不重复打扰。 */
  function checkPayConsistency(base, gross, ip, tax, unionFee, net) {
    var el = $('payCheck');
    if (!el) return;
    var msgs = [];
    if (base > 0 && gross > 0) {
      if (base > gross * 1.8) msgs.push('缴费基数比当月应发高 80% 以上，核对是否用了上年度口径');
      else if (base < gross * 0.5) msgs.push('缴费基数不到当月应发一半，核对是否漏填');
    }
    if (gross > 0 && ip + tax + unionFee > gross * 0.6) msgs.push('个人扣款超过应发 60%，核对比例或金额');
    if (net < 0) msgs.push('到手为负，检查工资与扣款');
    el.hidden = !msgs.length;
    el.innerHTML = msgs.length ? '<b>需要核对</b>' + msgs.join('；') : '';
  }

  function renderPayNumbers() {
    var base = payVal('payBase', pay.base);
    var ip = 0, ic = 0, fundIp = 0, fundIc = 0, rateP = 0, rateC = 0;

    pay.rows.forEach(function (r, i) {
      var tr = document.querySelector('#payRows tr[data-row="' + i + '"]');
      if (!tr) return;
      var a = payRound(base * r.p / 100, r.r);
      var b = payRound(base * r.c / 100, r.r);
      ip += a; ic += b; rateP += Number(r.p) || 0; rateC += Number(r.c) || 0;
      if (r.name.indexOf('公积金') >= 0) { fundIp += a; fundIc += b; }
      var setCell = function (k, v) {
        var el = tr.querySelector('[data-cell="' + k + '"]');
        if (el) el.textContent = fmtYuan(v);
      };
      setCell('ip', a);
      setCell('ic', b);
      setCell('sum', a + b);
    });

    var wage = payVal('payWage', pay.wage);
    var subsidy = payVal('paySubsidy', pay.subsidy);
    var tax = payVal('payTax', pay.tax);
    var unionFee = payVal('payUnion', pay.unionFee);

    /* 三个数首尾闭合：应发 = 工资 + 津贴；扣除 = 五险一金 + 个税 + 工会费；
       到手 = 应发 − 扣除。旧版把「应发」算成「工资 − 个人缴费」，方向就是反的。 */
    var gross = wage + subsidy;
    var cut = ip + tax + unionFee;
    var net = gross - cut;

    var fill = function (cell, v) {
      var el = document.querySelector('#payRows [data-cell="' + cell + '"]');
      if (el) el.textContent = v;
    };
    fill('rateSum', (Math.round(rateP * 10) / 10) + '% / ' + (Math.round(rateC * 10) / 10) + '%');
    fill('subIp', fmtYuan(ip));
    fill('subIc', fmtYuan(ic));
    fill('subSum', fmtYuan(ip + ic));
    fill('taxIp', fmtYuan(tax));
    fill('unionIp', fmtYuan(unionFee));
    fill('totalRate', gross ? '占应发 ' + (cut / gross * 100).toFixed(2) + '%' : '—');
    fill('totalIp', fmtYuan(cut));

    /* 到手拆成两笔到账：工资扣五险一金与工会费，个税从津贴里代扣 —— 与银行流水一致 */
    var pay1 = wage - ip - unionFee;
    var pay2 = subsidy - tax;
    var netEl = $('payNet');
    if (netEl) netEl.textContent = fmtYuan(net);
    if ($('payGross')) $('payGross').textContent = fmtYuan(gross);
    if ($('payCut')) $('payCut').textContent = fmtYuan(cut);
    if ($('payBarFill')) $('payBarFill').style.width = (gross > 0 ? Math.max(0, Math.min(100, net / gross * 100)) : 0).toFixed(2) + '%';
    if ($('payPct')) $('payPct').textContent = gross > 0 ? (net / gross * 100).toFixed(2) + '%' : '—';
    if ($('paySplit')) {
      $('paySplit').innerHTML =
        '<span><i>工资</i><b>' + fmtYuan(pay1) + '</b></span>' +
        '<span><i>津贴</i><b>' + fmtYuan(pay2) + '</b></span>';
    }

    /* 公积金是唯一「单位缴的钱也进你账户」的部分，单独拎出来说 */
    var fund = fundIp + fundIc;
    if ($('payFund')) {
      $('payFund').innerHTML = fund
        ? '<i>公积金账户每月入账</i><b>' + fmtYuan(fund) + '</b>' +
          '<em>单位 ' + fmtYuan(fundIc) + ' + 个人 ' + fmtYuan(fundIp) + ' · 一年 ' + fmtYuan(fund * 12) + '</em>'
        : '';
    }
    checkPayConsistency(base, gross, ip, tax, unionFee, net);
    if ($('payNote')) {
      $('payNote').textContent = base > gross + 0.01
        ? '缴费基数 ' + fmtYuan(base) + ' 按上年度月平均工资性收入核定，高于当月应发 ' + fmtYuan(gross) +
          '，所以扣款看起来比按工资算的更多。'
        : '按基数 ' + fmtYuan(base) + ' 计缴，比例改动会立刻重算；公积金按元取整、社保按分记账。';
    }
    /* 卡头给年度视角：到手总量与公积金年入账 */
    var sub = $('paySub');
    if (sub) {
      sub.textContent = '每年到手约 ' + fmtYuan(net * 12) + ' · 公积金年入账 ' + fmtYuan(fund * 12);
    }
  }
  function sortReimb() {
    /* 日期倒序，同一天保持先来后到 */
    pay.reimb.sort(function (a, b) { return a.date === b.date ? 0 : (a.date < b.date ? 1 : -1); });
  }
  /* 添加行那颗日期按钮：显示完整日期，点开是同一套日历浮层 */
  function paintReimbDate() {
    var hid = $('payReimbDate'), txt = $('payReimbDateText'), btn = $('payReimbDateBtn');
    var v = (hid && hid.value) || '';
    var ok = /^\d{4}-\d{2}-\d{2}$/.test(v);
    if (txt) txt.textContent = ok ? v : '选择日期';
    if (btn) btn.title = ok ? (v + ' · ' + weekLabel(v)) : '选择日期';
  }
  function renderReimb() {
    var list = $('payReimbList'), hint = $('payReimbHint'), total = $('payReimbTotal');
    if (!list) return;
    var sum = 0;
    pay.reimb.forEach(function (r) { sum += Number(r.amount) || 0; });
    list.innerHTML = pay.reimb.map(function (r) {
      return '<li data-rid="' + esc(r.id) + '">' +
        '<span class="pr-note">' + esc(r.note || '报销') + '</span>' +
        '<em class="pr-amt">' + fmtYuan(r.amount) + '</em>' +
        /* 每行自带日期：点开日历改，改完立刻重排 */
        '<button type="button" class="pr-date" data-reimb-date="' + esc(r.id) + '"' +
        ' title="改日期 · ' + esc(r.date || '') + '" aria-label="' + esc(r.note || '报销') + '的日期">' +
        '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3" stroke="currentColor" stroke-width="1.8"/>' +
        '<path d="M3 10h18M8 3v4M16 3v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>' +
        '<b>' + esc(r.date || '选日期') + '</b></button>' +
        '<button type="button" class="pr-del" data-reimb-del="' + esc(r.id) + '" title="删除这条" aria-label="删除 ' + esc(r.note || '报销') + '">×</button>' +
        '</li>';
    }).join('');
    list.hidden = !pay.reimb.length;
    if (hint) hint.hidden = !!pay.reimb.length;
    if (total) total.textContent = fmtYuan(sum);
    var sub = $('payReimbSub');
    if (sub) {
      sub.textContent = pay.reimb.length
        ? pay.reimb.length + ' 条 · 合计 ' + fmtYuan(sum) + ' · 日期可点开改'
        : '垫出去的钱、回来的钱，一条一条记';
    }
  }
  function renderPay() {
    if (!pay) return;
    payFillInputs();
    buildPayRows();
    renderPayNumbers();
    renderReimb();
  }
  function addReimb(e) {
    e.preventDefault();
    var note = ($('payReimbNote') && $('payReimbNote').value || '').trim();
    var amt = Number($('payReimbAmount') && $('payReimbAmount').value);
    var day = ($('payReimbDate') && $('payReimbDate').value) || '';
    if (!isFinite(amt) || amt <= 0) { toast('报销金额要大于 0', 'warn'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) day = todayStr();
    pay.reimb.unshift({
      id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      note: note || '报销',
      amount: round(amt),
      date: day
    });
    /* 新的排在最上面：按日期倒序，同一天按记的顺序 */
    sortReimb();
    savePay();
    if ($('payReimbNote')) $('payReimbNote').value = '';
    if ($('payReimbAmount')) $('payReimbAmount').value = '';
    renderReimb();
    toast('已记一笔报销 ' + fmtYuan(amt), 'success');
  }
  /* v1.11.4 #16：柱底数字是缩写，鼠标悬浮的 tooltip 已有精确值，
     但手机上没有 hover —— 长按柱子直接把这一月的三个精确数弹出来。 */
  function hideAmountPeek() {
    var tip = $('amountPeek');
    if (tip) tip.hidden = true;
  }
  function bindTrendPeek() {
    var el = $('chartTrend');
    if (!el) return;
    var timer = 0, sx = 0, sy = 0;
    el.addEventListener('pointerdown', function (e) {
      sx = e.clientX; sy = e.clientY;
      clearTimeout(timer);
      timer = setTimeout(function () {
        var inst = window.echarts && echarts.getInstanceByDom(el);
        var tip = $('amountPeek');
        if (!inst || !tip || !trendPeekRows.length) return;
        var r = el.getBoundingClientRect();
        var conv = inst.convertFromPixel({ xAxisIndex: 0 }, [sx - r.left, sy - r.top]);
        var idx = Math.round(Number(Array.isArray(conv) ? conv[0] : conv));
        if (!isFinite(idx)) idx = Math.round((sx - r.left) / Math.max(1, r.width) * (trendPeekRows.length - 1));
        idx = Math.max(0, Math.min(trendPeekRows.length - 1, idx));
        var row = trendPeekRows[idx];
        if (!row) return;
        tip.innerHTML = '<b>' + row.year + ' 年 ' + row.month + ' 月</b>' +
          '<span>支出 ' + fmtYuan(row.expense) + '</span>' +
          '<span>收入 ' + fmtYuan(row.income) + '</span>' +
          '<span>结余 ' + fmtYuan(row.balance) + '</span>';
        tip.style.left = Math.min(window.innerWidth - 176, Math.max(10, sx)) + 'px';
        tip.style.top = Math.max(10, sy - 14) + 'px';
        tip.hidden = false;
      }, 420);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      el.addEventListener(ev, function () { clearTimeout(timer); hideAmountPeek(); });
    });
    el.addEventListener('pointermove', function (e) {
      if (Math.abs(e.clientX - sx) > 12 || Math.abs(e.clientY - sy) > 12) { clearTimeout(timer); hideAmountPeek(); }
    });
    document.addEventListener('scroll', hideAmountPeek, true);
  }

  function initPay() {
    loadPay();
    renderPay();
    if ($('payReimbDate') && !$('payReimbDate').value) $('payReimbDate').value = todayStr();
    paintReimbDate();
    var wrap = document.querySelector('.pay-card');
    /* 社保卡：所有输入都委托在一个口子上，改比例立刻重算，改基数/工资也一样 */
    if (wrap) wrap.addEventListener('input', function (e) {
      var t = e.target;
      if (!t) return;
      /* v1.11.4 #11：数字框填负数 / 超大值时只标红并拦住保存，不把脏数字写进工资条 */
      if (t.type === 'number' && t.value !== '') {
        var nv = Number(t.value);
        var bad = !isFinite(nv) || nv < 0 || nv > 10000000;
        t.classList.toggle('is-invalid', bad);
        t.title = bad ? '请输入 0 – 10,000,000 之间的数字' : '';
        if (bad) return;
      }
      if (t.dataset && t.dataset.i !== undefined) {
        var i = Number(t.dataset.i), k = t.dataset.k;
        if (pay.rows[i]) pay.rows[i][k] = Number(t.value) || 0;
      } else if (t.id === 'payBase') pay.base = Number(t.value) || 0;
      else if (t.id === 'payWage') pay.wage = Number(t.value) || 0;
      else if (t.id === 'paySubsidy') pay.subsidy = Number(t.value) || 0;
      else if (t.id === 'payTax') pay.tax = Number(t.value) || 0;
      else if (t.id === 'payUnion') pay.unionFee = Number(t.value) || 0;
      savePay();
      renderPayNumbers();
    });
    if (wrap) wrap.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('#payReset')) {
        /* v1.14.0：这个按钮只管「社保与个税」这张表。
           以前直接 pay = payDefaults()，连 reimb 一起清成空数组 ——
           点一下恢复默认，右边那本报销台账就整本没了。台账归报销卡管，
           这里原样留下。 */
        var keepReimb = (pay && Array.isArray(pay.reimb)) ? pay.reimb : [];
        pay = payDefaults();
        pay.reimb = keepReimb;
        savePay();
        renderPay();
        if ($('payReimbDate') && !$('payReimbDate').value) $('payReimbDate').value = todayStr();
        toast('已恢复默认数字', 'info');
      }
    });
    /* 报销卡：删除、改日期都是自己的口子，和社保互不干扰。
       日期一律走 gpOpen 那颗通用日历浮层 —— 添加行和列表每行共用一套。 */
    var rbox = document.querySelector('.reimb-card');
    if ($('payReimbDateBtn')) $('payReimbDateBtn').addEventListener('click', function () {
      var btn = this;
      gpOpen(btn, ($('payReimbDate') && $('payReimbDate').value) || todayStr(), function (v) {
        if ($('payReimbDate')) $('payReimbDate').value = v;
        paintReimbDate();
      });
    });
    if (rbox) rbox.addEventListener('click', function (e) {
      var del = e.target.closest && e.target.closest('[data-reimb-del]');
      if (del) {
        var did = del.getAttribute('data-reimb-del');
        pay.reimb = pay.reimb.filter(function (r) { return r.id !== did; });
        savePay();
        renderReimb();
        return;
      }
      var dt = e.target.closest && e.target.closest('[data-reimb-date]');
      if (!dt) return;
      var rid = dt.getAttribute('data-reimb-date');
      var rec = pay.reimb.filter(function (r) { return r.id === rid; })[0];
      gpOpen(dt, (rec && rec.date) || todayStr(), function (v) {
        pay.reimb.forEach(function (r) { if (r.id === rid) r.date = v; });
        sortReimb();
        savePay();
        renderReimb();
        toast('日期已改到 ' + v, 'info');
      });
    });
    var form = $('payReimbForm');
    if (form) form.addEventListener('submit', addReimb);
  }

  function bindEvents() {
    /* 数字框防误改：聚焦中的 type=number，鼠标滚轮从上面划过会直接加减数值。
       记完账把鼠标移开很容易滚到金额框上，金额就悄悄变了。
       这里让滚轮只滚页面，不动数值。 */
    document.addEventListener('wheel', function (e) {
      var t = e.target;
      if (!t || t.tagName !== 'INPUT' || t.type !== 'number') return;
      if (document.activeElement === t) t.blur();
    }, { passive: true });
    /* #16 返回顶部：滚动超过一屏才出现，点一下平滑回顶 */
    var backTop = $('backTop');
    if (backTop) {
      var onScroll = function () { backTop.classList.toggle('is-on', (window.scrollY || document.documentElement.scrollTop) > 520); };
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
      backTop.addEventListener('click', function () {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    }
    /* 变宽到桌面时面板没有意义了（触发它的按钮已经藏起来），顺手收掉 */
    window.addEventListener('resize', function () { moveSideGlide(false); closeNavMore(); });
    var navs = document.querySelectorAll('.nav-item');
    for (var i = 0; i < navs.length; i++) {
      navs[i].addEventListener('click', function () {
        var tab = this.dataset.cubeTab;
        var v = this.dataset.view;
        /* 每次点「账单」都回到今天的天页面；其它视图照常切 */
        if (!tab && v === 'calendar') gotoToday();
        if (tab) jumpCube({ tab: tab });
        else setView(v);
      });
    }

    /* 手机端「更多」：开合、点空白收起、点条目跳转 */
    if ($('navMore')) $('navMore').addEventListener('click', function (e) {
      e.stopPropagation(); toggleNavMore();
    });
    if ($('navMoreVeil')) $('navMoreVeil').addEventListener('click', closeNavMore);
    if ($('navMoreSheet')) $('navMoreSheet').addEventListener('click', function (e) {
      var b = e.target.closest('.nav-item');
      if (!b) return;
      closeNavMore();
      var tab = b.dataset.cubeTab;
      if (tab) jumpCube({ tab: tab }); else setView(b.dataset.view);
    });

    bindSeg($('yearSwitch'), 'data-year', function (v) {
      state.year = v;
      if (/^\d{4}$/.test(v)) {
        state.calendarYear = Number(v);
        setSegActive($('calendarYear'), 'data-cy', v);
        if (state.calMonth.year !== Number(v)) {
          state.calMonth = { year: Number(v), month: state.calMonth.month };
          state.focusDate = '';
        }
      }
      renderAll();
    });
    /* 趋势小结右侧「较上月同期 ⇄」= 环比/同比开关（内容每次重绘都换，用委托） */
    var tsBox = $('trendSum');
    if (tsBox) tsBox.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.ts-cmp') : null;
      if (!b) return;
      state.trendCmp = b.getAttribute('data-cmp') === 'yoy' ? 'yoy' : 'mom';
      renderTrend(palette());
    });
    bindSeg($('trendScope'), 'data-scope', function (v) {
      state.trendScope = v;
      /* 副标题由 renderTrend 统一写：范围 + 粒度两件事都在那儿，这里不再单独改。
         v1.18.0 隐私：切到支出时把总收入 / 净结余 / 储蓄率、结余变化、社保个税一起收起；
         切回来再把 KPI 与结余图重新画出来。 */
      renderKpis();
      renderTrend(palette());
      renderBalance(palette());
      try { renderAnnual(); } catch (e2) { /* 年度总结跟着隐私口径重画 */ }
      var balEl = $('chartBalance');
      if (charts.chartBalance && balEl && balEl.offsetWidth) charts.chartBalance.resize();
    });

    bindSeg($('calendarYear'), 'data-cy', function (v) {
      state.calendarYear = Number(v);
      renderCalendar(palette());
    });

    /* v1.0.98：桌面侧栏那颗与手机顶栏右侧那颗共用同一套换肤 */
    ['themeBtn', 'themeBtnM'].forEach(function (id) {
      var b = $(id);
      if (b) b.addEventListener('click', function () {
        setTheme(state.theme === 'dark' ? 'light' : 'dark');
      });
    });
    bindColorPanel();
    bindHelp();
    bindNotes();

    /* 概览条格子 → 跳转（本身就是 button，回车/空格天然可用） */
    var kpis = document.querySelectorAll('.stat-cell[data-jump]');
    for (var k = 0; k < kpis.length; k++) {
      kpis[k].addEventListener('click', function () { jumpFromKpi(this.dataset.jump); });
    }

    /* 表单 */
    var form = $('entryForm');
    /* #20 自然语言快速记账：在「内容」里写「午餐 35」「打车 28.5」，
       失焦或回车时把末尾的数字抽出来填进金额框，人只需确认分类。
       只在金额为空时填，避免覆盖用户已经输入的值。 */
    var noteEl = $('fNote'), amtEl = $('fAmount');
    function parseQuickAmount() {
      if (!noteEl || !amtEl || amtEl.value) return false;
      var txt = String(noteEl.value || '').trim();
      var m = /^(.+?)[\s：:]+([¥￥]?\d+(?:\.\d{1,2})?)\s*$/.exec(txt);
      if (!m || !m[1].trim()) return false;
      var v = Number(m[2].replace(/[¥￥]/g, ''));
      if (!isFinite(v) || v <= 0) return false;
      amtEl.value = v.toFixed(2);
      noteEl.value = m[1].trim();
      toast('已填金额 ' + fmtYuan(v), 'info');
      return true;
    }
    if (noteEl) {
      noteEl.addEventListener('blur', parseQuickAmount);
      noteEl.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); parseQuickAmount(); if (amtEl) amtEl.focus(); }
      });
      noteEl.placeholder = '午餐 35、房租 2800（写数字自动填金额）';
    }
    if (form) form.addEventListener('submit', submitEntry);
    /* 编辑弹窗：任何一处输入都重新判一次「和打开时相比改了吗」 */
    if (form) {
      form.addEventListener('input', refreshSaveLabel);
      form.addEventListener('change', refreshSaveLabel);
    }
    if ($('typeToggle')) $('typeToggle').addEventListener('click', function (e) {
      var b = e.target.closest('button[data-type]');
      if (b) setEntryType(b.dataset.type);
    });
    /* 支出 / 收入滑块：和日历那几组同款，按住鼠标能一路拖过去。
       拖动时它自己点中间的按钮，走的还是上面那条 setEntryType 链路。 */
    enableSegDrag($('typeToggle'));
    /* v1.10.0 #18：页面进后台就冻住今日呼吸与流光，回来再继续。
       只停动画不改颜色，避免切回来闪一下。 */
    document.addEventListener('visibilitychange', function () {
      document.documentElement.classList.toggle('page-hidden', !!document.hidden);
    });
    if ($('fCategory')) $('fCategory').addEventListener('change', function () {
      modalCatManual = true;
      paintSelect($('fCategory'));
      fillSubOptions();
      renderNoteSugs();
    });
    if ($('noteSugs')) $('noteSugs').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.note-sug') : null;
      if (!b || !$('fNote')) return;
      $('fNote').value = b.dataset.note || '';
      $('fNote').dispatchEvent(new Event('input', { bubbles: true }));
      $('fNote').focus();
    });
    if ($('fSub')) $('fSub').addEventListener('change', updateSubHint);
    if ($('fNote')) $('fNote').addEventListener('input', function () {
      /* 边打边认：连收支方向一起认 —— 写「工资」自动切收入，
         写「午饭」自动切回支出并选餐饮。自己手点过分类之后只锁分类，方向照认 */
      var hit = guessEntry(this.value);
      if (hit) {
        if (hit.type !== state.entryType) setEntryType(hit.type);
        var sel2 = $('fCategory');
        if (!modalCatManual && sel2 && sel2.value !== hit.cat) {
          sel2.value = hit.cat;
          paintSelect(sel2);
          fillSubOptions();
          return;
        }
      }
      updateSubHint();
    });
    if ($('modalClose')) $('modalClose').addEventListener('click', closeModal);
    if ($('modalCancel')) $('modalCancel').addEventListener('click', closeModal);
    if ($('modalDelete')) $('modalDelete').addEventListener('click', function () {
      if (state.editingId) openConfirm(state.editingId);
    });
    /* v1.0.38 · 只有「在遮罩上按下、又在遮罩上松手」才算点空白处。
       以前只判 click 的 target：在弹窗里按住鼠标往外一拖，松手时浏览器把 click
       派给两者的共同祖先（也就是遮罩），弹窗就这么被误关了。
       现在按下那一刻记住起手位置，松手位置对不上就不关。 */
    function backdropDismiss(back, onClose) {
      if (!back) return;
      var downOnBack = false;
      back.addEventListener('mousedown', function (e) { downOnBack = (e.target === back); });
      back.addEventListener('pointerdown', function (e) { downOnBack = (e.target === back); });
      back.addEventListener('click', function (e) {
        if (e.target === back && downOnBack) { downOnBack = false; onClose(); return; }
        downOnBack = false;
      });
    }
    backdropDismiss($('modalBackdrop'), closeModal);
    if ($('confirmCancel')) $('confirmCancel').addEventListener('click', function () { closeConfirm(); });
    if ($('confirmOk')) $('confirmOk').addEventListener('click', confirmDelete);
    backdropDismiss($('confirmBackdrop'), closeConfirm);
    if ($('undoBtn')) $('undoBtn').addEventListener('click', doUndo);
    bindDonutYear();
    bindDonutMode();
    bindTrendYear();
    bindSeg($('annualYear'), 'data-ay', function (v) {
      state.annualYear = Number(v);
      renderAnnual();
    });
    var annualBody = $('annualBody');
    if (annualBody) annualBody.addEventListener('click', function (e) {
      var mb = e.target.closest ? e.target.closest('[data-an-month]') : null;
      if (mb) {
        jumpToDetail({ reset: true, year: Number(state.annualYear), month: Number(mb.getAttribute('data-an-month')), scale: 'month' });
        return;
      }
      var db = e.target.closest ? e.target.closest('[data-an-day]') : null;
      if (db) jumpToDay(db.getAttribute('data-an-day'));
    });
    bindSeg($('weightYear'), 'data-wy', function (v) {
      state.weightYear = v;
      renderCharts('overview', 'instant');
    });
    bindSeg($('weightMode'), 'data-wm', function (v) {
      state.weightMode = v;
      renderCharts('overview', 'instant');
    });
    /* v1.0.40：魔方子页在 iframe 里开弹窗时，父页这一层也跟着糊起来。
       v1.0.43：这一层改成整屏一张、中间给 iframe 挖洞。
       子页是透明的（html.is-embed），整屏铺过去会和他自己那张 42% / 7px
       叠成两层，左右两侧的虚化就深浅不一。洞的位置按 iframe 真实矩形写。 */
    var veil = $('cubeGlobalVeil');
    function veilBand() {
      if (!veil || veil.hidden) return;
      var f = $('cubeFrame');
      if (!f) return;
      var r = f.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var W = Math.round(window.innerWidth), H = Math.round(window.innerHeight);
      var x = Math.round(r.left), y = Math.round(r.top);
      var w = Math.round(r.width), h = Math.round(r.height);
      /* 外圈顺时针、内圈逆时针：nonzero 规则下内圈就是一个洞 */
      veil.style.clipPath = 'path("M0 0H' + W + 'V' + H + 'H0Z ' +
        'M' + x + ' ' + y + 'V' + (y + h) + 'H' + (x + w) + 'V' + y + 'Z")';
      veil.style.webkitClipPath = veil.style.clipPath;
    }
    function cubeCloseFrameModal() {
      var f = $('cubeFrame');
      if (f && f.contentWindow) { try { f.contentWindow.postMessage({ __cubeModalClose: true }, '*'); } catch (e) {} }
    }
    if (veil) {
      veil.addEventListener('click', function () { cubeCloseFrameModal(); });
      window.addEventListener('resize', veilBand);
    }
    window.addEventListener('message', function (e) {
      var d = e && e.data; if (!d || !d.__cubeModal) return;
      var veil = $('cubeGlobalVeil'); if (!veil) return;
      if (d.open) {
        veil.hidden = false;
        veilBand();
        requestAnimationFrame(function () { veil.classList.add('is-on'); veilBand(); });
      } else {
        veil.classList.remove('is-on');
        setTimeout(function () { veil.hidden = true; }, 240);
      }
    });
    document.addEventListener('keydown', function (e) {
      /* 确认弹窗最优先：它盖在编辑弹窗之上，但焦点往往还留在底层表单的输入框里。
         不先拦住 Enter，浏览器会把按键送进底层 form 触发表单提交（等于误点了「保存」）。
         所以只要确认框开着，Enter = 确认删除，Tab 之外一律不让事件往下走。 */
      var confirmOpen = $('confirmBackdrop') && !$('confirmBackdrop').hidden;
      if (confirmOpen && e.key === 'Enter') {
        e.preventDefault();
        e.stopImmediatePropagation();
        confirmDelete();
        return;
      }
      if (e.key === 'Escape') {
        /* 快捷键帮助是浮在最上层的面板，先收它 */
        var hb = $('helpBackdrop');
        if (hb && !hb.hidden) { toggleHelp(false); return; }
        /* 「更多」是浮在最上层的面板，先收它 */
        if ($('navMoreSheet') && !$('navMoreSheet').hidden) { closeNavMore(); return; }
        if (dp.open) { closeDp(); return; }
        if (cmpOpen) { closeCmp(); return; }
        /* 魔方 / 比赛弹窗在 iframe 里：焦点留在父页时父页先接到这个键，
           直接转给子页走它的顶层优先路径（确认框 → 编辑弹窗 → 目录弹窗） */
        if (veil && !veil.hidden) { cubeCloseFrameModal(); return; }
        if (!$('confirmBackdrop').hidden) { closeConfirm(); return; }
        if ($('noteLightbox') && !$('noteLightbox').hidden) { closeNoteLightbox(); return; }
        closeModal('esc');
        return;
      }
      /* Delete 快速删除：只在编辑态弹窗打开、且焦点不在输入框时触发。
         用 Delete 不用 Backspace，免得打字删字误触。 */
      if (e.key === 'Delete' && state.editingId) {
        var mb = $('modalBackdrop'), cb = $('confirmBackdrop');
        if (mb && !mb.hidden && cb && cb.hidden) {
          e.preventDefault(); openConfirm(state.editingId); return;
        }
      }
      /* #22 快捷键：N 记一笔、/ 聚焦搜索。输入框里打字时不抢键。 */
      var tag = (e.target && e.target.tagName || '').toLowerCase();
      var typing = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
      if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'n' || e.key === 'N') {
          e.preventDefault();
          if (state.view === 'notes') noteStartNew(state.notesDay || todayStr(), 'side');
          else openModal();
          return;
        }
        if (e.key === '/') {
          e.preventDefault();
          if (state.view === 'notes') {
            var ns = $('ntSearch');
            if (ns) { ns.focus(); }
            setView('notes');
            if (ns) ns.focus();
            return;
          }
          var si = $('searchInput');
          if (si) { setView('calendar'); si.focus(); }
          return;
        }
        /* v1.0.105：? 键唤起快捷键帮助。Shift+/ 在很多键盘上就是 ?，
           两种都认；输入框里打字时不抢键，所以放在 typing 守卫之后。 */
        if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
          e.preventDefault(); toggleHelp(true); return;
        }
      }
      /* ← → 翻页：年 / 月 / 周 / 天 四种粒度都走 softStep，
         和两颗箭头、滚轮同一套出入动效 */
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (state.view !== 'calendar') return;
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
        if (dp.open || cmpOpen || !$('modalBackdrop').hidden || !$('confirmBackdrop').hidden) return;
        var t = e.target;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
        e.preventDefault();
        softStep(e.key === 'ArrowLeft' ? -1 : 1);
      }
    });

    /* 改了内容或金额，上一次的「重复已确认」就作废，重新判一次 */
    function dupReset(e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('#quickEntryForm')) quickDupAck = false;
      else if (t.closest('#entryForm')) entryDupAck = false;
    }
    document.addEventListener('input', dupReset);
    document.addEventListener('change', dupReset);

    /* 日历：粒度 / 步进 / 筛选 / 交互 */
    bindSeg($('scaleSeg'), 'data-scale', function (v) { setScale(v); });
    bindWheelPaging();
    bindSwipePaging();
    if ($('calPrev')) $('calPrev').addEventListener('click', function () { softStep(-1); });
    if ($('calNext')) $('calNext').addEventListener('click', function () { softStep(1); });
    if ($('calToday')) $('calToday').addEventListener('click', function () {
      gotoToday();
      renderBoard(); renderCharts('calendar');
    });
    /* 工具条里不再重复放一个"记一笔"：顶栏那个一直都在，
       在日历页时把它的默认日期接到当前视图上 */
    if ($('addBtn')) $('addBtn').addEventListener('click', function () {
      /* v1.0.35：站在魔方工作台里时，「记一笔」跟着当前子页走：
         魔方统计 -> 新增购买记录；比赛记录 -> 新增比赛；其余 -> 原来的记一笔。 */
      if (state.view === 'cube') {
        var f = $('cubeFrame');
        var tab = 'cubes';
        try {
          var d = f && f.contentWindow && f.contentWindow.document;
          var active = d && d.querySelector('.panel.active');
          if (active) tab = active.id;
        } catch (e) { /* 跨域/未加载就按魔方统计处理 */ }
        if (tab === 'cubes' || tab === 'competitions') {
          var sent = false;
          try { sent = !!(f && f.contentWindow && (f.contentWindow.postMessage({ __cubeAdd: tab }, '*'), true)); } catch (e) {}
          if (sent) return;
        }
      }
      openModal(null, state.view === 'calendar' ? defaultAddDate() : '');
    });
    if ($('calTitle')) $('calTitle').addEventListener('click', function (e) {
      e.stopPropagation();
      if (cmpOpen) closeCmp(); else openCmp();
    });
    if ($('cmpPrev')) $('cmpPrev').addEventListener('click', function () { shiftCmp(-1); });
    if ($('cmpNext')) $('cmpNext').addEventListener('click', function () { shiftCmp(1); });
    var cmpMonths = $('cmpMonths');
    if (cmpMonths) cmpMonths.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.year) {
        setCalMonth(Number(b.dataset.year), state.calMonth.month); closeCmp(); return;
      }
      if (b.dataset.month) {
        setCalMonth(cmpYear, Number(b.dataset.month)); closeCmp(); return;
      }
      if (b.dataset.weekStart) {
        state.scale = 'week';
        setScaleActive('week');
        setAnchor(new Date(b.dataset.weekStart + 'T00:00:00'));
        state.focusDate = '';
        renderBoard(); renderCharts('calendar'); closeCmp(); return;
      }
      if (b.dataset.date) {
        jumpToDay(b.dataset.date); closeCmp(); return;
      }
    });
    document.addEventListener('click', function (e) {
      if (!cmpOpen) return;
      var t = $('calTitle'), pop = $('calMonthPop');
      if ((t && t.contains(e.target)) || (pop && pop.contains(e.target))) return;
      closeCmp();
    });

    if ($('searchInput')) $('searchInput').addEventListener('input', debounce(function (e) {
      state.filters.q = e.target.value; renderBoard();
    }, 180));
    if ($('saveAlert')) $('saveAlert').addEventListener('click', function (e) {
      var st = e.target;
      if (st && st.closest && st.closest('#saveAlertClose')) { hideSaveAlert(); return; }
      if (st && st.closest && st.closest('#saveAlertForce')) {
        if (window.QZSync && typeof window.QZSync.forcePush === 'function') window.QZSync.forcePush();
        else toast('云同步还没就绪，请稍后再试', 'info');
      }
    });
    if ($('priciestBody')) $('priciestBody').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('.pr-row[data-day]') : null;
      if (b && b.dataset.day) jumpToDay(b.dataset.day);
    });
    bindSeg($('ymSumSeg'), 'data-yms', function (v) { state.ymSum = v; state.ymSumAuto = false; renderBoard(); });
    bindTrendPeek();
    bindSeg($('typeSeg'), 'data-type', function (v) {
      /* v1.16.2：筛选方向变了，口径重新跟随，不把旧选择带到新筛选里。 */
      state.ymSumAuto = true;
      state.filters.type = v;
      if (v === 'income' && state.filters.category !== 'all' && state.filters.category !== '收入') {
        state.filters.category = 'all';
        state.filters.sub = 'all';
      }
      /* v1.18.0 隐私：切到「支」时，若正停在「收入」分类就退回全部 */
      if (v === 'expense' && state.filters.category === '收入') {
        state.filters.category = 'all';
        state.filters.sub = 'all';
      }
      syncFilterUI(); renderBoard();
    });
    var chips = $('catChips');
    if (chips) chips.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-cat]');
      if (!b) return;
      /* v1.16.2：筛选方向变了，口径重新跟随，不把旧选择带到新筛选里。 */
      state.ymSumAuto = true;
      if (state.filters.type === 'expense' && b.dataset.cat === '收入') return;
      state.filters.category = b.dataset.cat;
      state.filters.sub = 'all';
      if (state.filters.type === 'income' && b.dataset.cat !== 'all' && b.dataset.cat !== '收入') state.filters.type = 'all';
      syncFilterUI(); renderBoard();
    });
    /* 分类 / 子类筛选条（日历上方） */
    /* 分类 / 子类两条等宽分段控件，事件委托在稳定的 .ct-filters 上 */
    var catBar = document.querySelector('.ct-filters');
    if (catBar) catBar.addEventListener('click', function (e) {
      var c = e.target.closest('button[data-cat]');
      if (c) {
      /* v1.16.2：筛选方向变了，口径重新跟随，不把旧选择带到新筛选里。 */
      state.ymSumAuto = true;
        if (state.filters.type === 'expense' && c.dataset.cat === '收入') return;
        state.filters.category = c.dataset.cat;
        state.filters.sub = 'all';
        if (state.filters.type === 'income' && c.dataset.cat !== 'all' && c.dataset.cat !== '收入') state.filters.type = 'all';
        syncFilterUI(); renderBoard();
        return;
      }
      var s = e.target.closest('button[data-sub]');
      if (s) {
        state.filters.sub = (state.filters.sub === s.dataset.sub || s.dataset.sub === 'all') ? 'all' : s.dataset.sub;
        syncFilterUI(); renderBoard();
        return;
      }
      var spec = null;
      ['amount', 'weekday'].some(function (k) {
        var b = e.target.closest('button[data-' + k + ']');
        if (b) { spec = { k: k, v: b.dataset[k] }; return true; }
        return false;
      });
      if (spec) {
        var f = state.filters;
        var nv = spec.v === 'all' ? 'all' : (f[spec.k] === spec.v ? 'all' : spec.v);
        f[spec.k] = nv;
        if (spec.k === 'weekday') f.weekday = nv;
        syncFilterUI(); renderBoard();
      }
    });
    function resetBoardFilters() {
      state.filters = { q: '', type: 'all', category: 'all', sub: 'all', weekday: 'all', amount: 'all' };
      state.focusDate = '';
      syncFilterUI(); renderBoard();
    }
    if ($('resetFilters')) $('resetFilters').addEventListener('click', function () {
      resetBoardFilters(); toast('筛选条件已重置', 'info');
    });
    /* 380 及以下的工具条塞不下「重置」（搜索 / 今天 / 收支 / 筛选 刚好一行），
       那就把它挪进筛选面板里 —— 复位本来就是筛选的一部分，位置反而更顺。
       事件是按 id 绑的，搬节点不影响点击；变宽再挪回原位。 */
    (function () {
      var mq = window.matchMedia('(max-width: 380px)');
      var btn = $('resetFilters');
      if (!btn) return;
      function place() {
        var panel = $('ctFilters'), right = document.querySelector('.ct-right');
        if (!panel || !right) return;
        if (mq.matches) {
          if (btn.parentNode !== panel) panel.appendChild(btn);
        } else if (btn.parentNode !== right) {
          var anchor = $('exportBtn') || $('ctFilterToggle');
          if (anchor && anchor.parentNode === right) right.insertBefore(btn, anchor);
          else right.appendChild(btn);
        }
      }
      place();
      if (mq.addEventListener) mq.addEventListener('change', place);
      else if (mq.addListener) mq.addListener(place);
    })();
    /* 「回到今天」的落脚点随宽度走：
       桌面 —— 留在 年/月/周/天 后面，和粒度控件共用一条 40px 基线；
       手机 —— 挪到搜索框右边。手机工具条是「日期一行 / 搜索一行」，
       它要是还站粒度后面，就得独自再占一行，白白吃掉 46px 首屏。
       事件按 id 绑，搬节点不影响点击。 */
    (function () {
      var mq = window.matchMedia('(max-width: 760px)');
      var btn = $('calToday');
      if (!btn) return;
      function place() {
        var seg = $('scaleSeg'), field = document.querySelector('.ct-right .search-field');
        if (!seg || !field) return;
        if (mq.matches) {
          if (btn.previousElementSibling !== field) field.parentNode.insertBefore(btn, field.nextSibling);
        } else if (btn.previousElementSibling !== seg) {
          seg.parentNode.insertBefore(btn, seg.nextSibling);
        }
      }
      place();
      if (mq.addEventListener) mq.addEventListener('change', place);
      else if (mq.addListener) mq.addListener(place);
    })();
    if ($('boardReset')) $('boardReset').addEventListener('click', resetBoardFilters);
    /* v1.12.9：那颗按钮以前直接调 exportCsv，而 CSV 走的是"当前范围"，
       默认在天视图点一下只导出 1 条，却把"多久没备份"的计时清零了。
       现在改成菜单：完整备份（JSON，能还原）与全部 CSV，两件事分开。 */
    bindExportMenu();
    bindScaleMenu();

    /* v1.8.5：最近记录「全部」浮层的开关。放这里而不是每次重绘都绑，
       避免 renderSubBar 反复重绘时叠加监听。 */
    var rsMoreBtn = $('rsMore');
    if (rsMoreBtn) rsMoreBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var pop = $('recentPop');
      if (pop && !pop.hidden) { closeRecentPop(); return; }
      openRecentPop();
    });
    document.addEventListener('pointerdown', function (e) {
      var pop = $('recentPop');
      if (!pop || pop.hidden) return;
      if (e.target.closest && (e.target.closest('#recentPop') || e.target.closest('#rsMore'))) return;
      closeRecentPop();
    }, true);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeRecentPop(); });
    window.addEventListener('resize', closeRecentPop);

    /* 棋盘：条目 / 空格 / 更多 / 年视图小格 —— 全部走一张委托表 */
    var boardEl = document.querySelector('.cal-board');
    if (boardEl) boardEl.addEventListener('click', function (e) {
      var qt = e.target.closest('[data-qtype]');
      if (qt) {
        quickType = qt.dataset.qtype === 'income' ? 'income' : 'expense';
        var qbs = document.querySelectorAll('#quickEntryForm [data-qtype]');
        for (var qi = 0; qi < qbs.length; qi++) qbs[qi].classList.toggle('is-active', qbs[qi].dataset.qtype === quickType);
        var qSeg = $('qTypeSeg');
        if (qSeg) {
          var qI = quickType === 'income' ? 1 : 0;
          qSeg.dataset.active = String(qI);
          qSeg.style.setProperty('--seg-i', String(qI));
          resetSegInd(qSeg);
        }
        fillQuickCats();
        return;
      }

      /* v1.17.2：本月分类图例点一下 —— 直接看这个类这个月的明细。
         和统计页热力矩阵点格子是同一条下钻路径，口径一致。 */
      var dcl = e.target.closest('[data-de-cat]');
      if (dcl) {
        jumpToDetail({
          reset: true, category: dcl.getAttribute('data-de-cat'),
          scale: 'month',
          year: Number(dcl.getAttribute('data-de-y')),
          month: Number(dcl.getAttribute('data-de-m'))
        });
        return;
      }

      /* 「今日统计」里的柱/格/折线点都带日期，点一下就翻到那天 */
      var jd = e.target.closest('[data-jump-day]');
      if (jd) { jumpToDay(jd.dataset.jumpDay); return; }

      var more = e.target.closest('[data-more]');
      if (more) { jumpToDay(more.dataset.more); return; }

      var ymHead = e.target.closest('.ym-head[data-month]');
      if (ymHead) { gotoMonth(state.calMonth.year, Number(ymHead.dataset.month)); return; }

      var ym = e.target.closest('.ym-day[data-date]');
      if (ym) {
        /* v1.0.105：点年历格子直接下钻到对应月份的月历，和点月份标题一致，
           少一次「先跳到那天、再切月」的翻页。想看某天，进月历后再点格子。 */
        var mk = /^(\d{4})-(\d{2})/.exec(ym.dataset.date);
        if (mk) gotoMonth(Number(mk[1]), Number(mk[2]));
        return;
      }

      var add = e.target.closest('[data-add]');
      if (add) { openModal(null, add.dataset.add, 'cell'); return; }

      /* 常备提醒条上的「还有 N 笔 / 收起」 */
      if (e.target.closest('[data-due-more]')) { dueExpanded = true; renderDueStrip(); return; }
      if (e.target.closest('[data-due-less]')) { dueExpanded = false; renderDueStrip(); return; }

      /* 固定支出提醒上的「记一笔」：预填名目 / 金额 / 分类，
         日期用这条账「通常记的日号」，不是今天 —— 房租是 5 号交的，
         今天 22 号才看到提醒并补记，就应该落回 5 号，否则当月的
         「哪几天有支出」和日均可支配金额都会被这笔错的日期带偏。 */
      var due = e.target.closest('[data-due]');
      if (due) {
        var f = dueList[Number(due.getAttribute('data-due'))];
        if (f) {
          var now = new Date();
          /* 日号可能超出当月天数（31 号遇到 2 月），收到月末 */
          var dim = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
          var dd = Math.min(f.day, dim);
          var back = dateKey(new Date(now.getFullYear(), now.getMonth(), dd));
          /* 通常日还没到就已经记过了？那说明这条是提前记的，落今天更合理 */
          if (back > todayStr()) back = todayStr();
          dueSaveOnce = true;
          prefillEntry({ note: f.note, amount: f.amount, category: f.category, sub: f.sub, type: 'expense', date: back });
          if (back !== todayStr()) toast('日期已按你通常的 ' + f.day + ' 号填好', 'info');
          return;
        }
      }

      var item = e.target.closest('[data-id]');
      if (item) {
        /* 点具体某一笔（月历 / 周历 / 日页都一样）直接开编辑弹窗，
           不再把人甩到当天的页面 —— 只是想改个数，不该丢上下文。
           想看当日明细走别的入口：双击格子、或格子右上角的「+N」。 */
        var rec = allRecords().filter(function (r) { return r.id === item.dataset.id; })[0];
        if (rec) openModal(rec);
        return;
      }

      var cell = e.target.closest('.cal-cell[data-date]');
      if (cell && cell.dataset.other === '0') { queueCellAdd(cell.dataset.date); return; }

      var wk = e.target.closest('.wk-col[data-date]');
      if (wk) queueCellAdd(wk.dataset.date);
    });

    /* 双击格子 = 进当日明细。双击的前一下已经在队列里排了个「记一笔」，
       这里先把它撤掉（慢双击连已经弹出的框一起收回），再跳转。 */
    if (boardEl) boardEl.addEventListener('dblclick', function (e) {
      var cell = e.target.closest('.cal-cell[data-date], .wk-col[data-date]');
      if (!cell || cell.dataset.other === '1') return;
      absorbDoubleTap(cell.dataset.date);
      jumpToDay(cell.dataset.date);
    });

    /* 判定窗内第二下按下去 = 一次双击正在进行：立刻撤掉挂起的弹框，
       不用等 dblclick 事件到（这样快双击全程都不会闪出浮层）。 */
    if (boardEl) boardEl.addEventListener('pointerdown', function (e) {
      if (cellTapTimer) cancelCellAdd();
      startCellLongPress(e);
    }, true);

    /* v1.0.105：长按日期格子 = 快捷菜单（记一笔 / 看明细 / 复制该日到今天）。
       用 pointer 事件统一鼠标与触摸：按下起 520ms 计时，中途移动超阈值就取消
       （那是翻页手势），真触发时撤掉挂起的单击弹框并压住随后的 click。 */
    var LP_MS = 520, LP_MOVE = 12;
    var lpTimer = 0, lpStart = null, lpSwallowClick = false;
    /* 有些浏览器在 touchstart 那一刻就已经起了一段文字选区（样式还没来得及挡住），
       菜单弹出来时再清一次，避免格子里留着一条蓝底高亮。 */
    function clearTextSelection() {
      try {
        var sel = window.getSelection && window.getSelection();
        if (sel && sel.rangeCount) sel.removeAllRanges();
      } catch (err) { /* 取不到选区就算了，不影响菜单 */ }
    }
    function hideCellMenu() {
      var m = $('cellMenu'); if (m) m.hidden = true;
      lpStart = null;
    }
    function startCellLongPress(e) {
      var cell = e.target.closest ? e.target.closest('.cal-cell[data-date], .wk-col[data-date]') : null;
      if (!cell || cell.dataset.other === '1') return;
      if (!$('modalBackdrop').hidden || !$('confirmBackdrop').hidden) return;
      cancelLongPress();
      lpStart = { key: cell.dataset.date, x: e.clientX, y: e.clientY, id: e.pointerId };
      lpTimer = setTimeout(function () {
        lpTimer = 0;
        if (!lpStart) return;
        lpSwallowClick = true;   /* 吞掉长按松手后的那一下格子 click，一次性 */
        cancelCellAdd();
        clearTextSelection();
        showCellMenu(lpStart.key, lpStart.x, lpStart.y);
        lpStart = null;
      }, LP_MS);
    }
    function cancelLongPress() {
      if (lpTimer) { clearTimeout(lpTimer); lpTimer = 0; }
      lpStart = null;
    }
    function showCellMenu(date, x, y) {
      var m = $('cellMenu'); if (!m) return;
      m.dataset.date = date;
      var dayRecs = allRecords().filter(function (r) { return r.date === date; });
      var copyBtn = m.querySelector('[data-act="copy"]');
      if (copyBtn) copyBtn.disabled = dayRecs.length === 0;
      m.hidden = false;
      /* 优先落在指针右下方，贴边时翻到另一侧。
         尺寸用 offsetWidth/Height 取：此刻弹入动画正跑着 scale，
         getBoundingClientRect 会量到缩小后的框，翻转就会差出几十像素。 */
      var mw = m.offsetWidth, mh = m.offsetHeight;
      var left = x + 10, top = y + 10;
      if (left + mw > window.innerWidth - 8) left = x - mw - 10;
      if (top + mh > window.innerHeight - 8) top = y - mh - 10;
      left = Math.max(8, left);
      top = Math.max(8, top);
      m.style.left = left + 'px';
      m.style.top = top + 'px';
      /* 弹出动效的缩放原点：取离指针最近的那个角，视觉上像从手指尖长出来。
         菜单默认落在指针右下 10px，所以通常是左上角；贴边翻到另一侧时自动换角。 */
      m.style.setProperty('--cm-ox', Math.min(Math.max(x - left, 10), Math.max(10, mw - 10)) + 'px');
      m.style.setProperty('--cm-oy', Math.min(Math.max(y - top, 10), Math.max(10, mh - 10)) + 'px');
    }
    if (boardEl) {
      boardEl.addEventListener('pointermove', function (e) {
        if (!lpStart || (lpStart.id !== undefined && e.pointerId !== lpStart.id)) return;
        if (Math.abs(e.clientX - lpStart.x) > LP_MOVE || Math.abs(e.clientY - lpStart.y) > LP_MOVE) cancelLongPress();
      }, true);
      boardEl.addEventListener('pointerup', cancelLongPress, true);
      boardEl.addEventListener('pointercancel', cancelLongPress, true);
    }
    document.addEventListener('pointerdown', function (e) {
      var m = $('cellMenu');
      if (m && !m.hidden && !(e.target.closest && e.target.closest('#cellMenu'))) hideCellMenu();
    }, true);
    /* Android 长按文字会直接弹系统菜单（选中 + 复制/搜索），走的是 contextmenu。
       样式已经关了选中，这里再兜一层，保证长按只出我们自己的浮层。 */
    document.addEventListener('contextmenu', function (e) {
      var cell = e.target.closest ? e.target.closest('.cal-cell[data-date], .wk-col[data-date]') : null;
      if (cell) e.preventDefault();
    });
    var cellMenu = $('cellMenu');
    if (cellMenu) cellMenu.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('button[data-act]') : null;
      if (!b) return;
      var date = cellMenu.dataset.date;
      hideCellMenu();
      lpSwallowClick = false;
      if (b.dataset.act === 'add') { openModal(null, date, 'cell'); return; }
      if (b.dataset.act === 'detail') { jumpToDay(date); return; }
      if (b.dataset.act === 'copy') {
        var today = todayStr();
        var recs = allRecords().filter(function (r) { return r.date === date && r.type !== 'income'; });
        var copied = 0;
        recs.forEach(function (r) {
          var msg = commitEntry({ date: today, type: r.type, category: r.category, sub: r.sub || '', note: r.note, amount: r.amount, dupAck: true });
          if (!msg) copied++;
        });
        toast(copied ? '已把 ' + date + ' 的 ' + copied + ' 笔支出复制到今天' : '那天没有可复制的支出', copied ? 'success' : 'info');
        renderAll();
      }
    });
    /* 长按触发后的那一下 click 要吞掉，否则会再走单击记一笔 / 双击看明细。
       一次性标记：只吞紧接着的那一下，之后用户的真实点击照常响应。 */
    document.addEventListener('click', function (e) {
      if (!lpSwallowClick) return;
      lpSwallowClick = false;
      e.stopPropagation(); e.preventDefault();
    }, true);

    /* 天页内嵌表单是每次重绘都重建的，事件只能委托在稳定的 .cal-board 上 */
    if (boardEl) {
      boardEl.addEventListener('submit', function (e) {
        if (e.target && e.target.id === 'quickEntryForm') submitQuick(e);
        if (e.target && e.target.id === 'weightForm') submitWeight(e);
      });
      boardEl.addEventListener('input', function (e) {
        if (!e.target || e.target.id !== 'qNote') return;
        /* 天页表单同理：认方向 + 认分类，手选过分类就不再覆盖分类 */
        var hit = guessEntry(e.target.value);
        if (hit) {
          if (hit.type !== quickType) {
            quickType = hit.type;
            var seg = $('qTypeSeg');
            if (seg) {
              var qi = quickType === 'income' ? 1 : 0;
              seg.dataset.active = String(qi);
              seg.style.setProperty('--seg-i', String(qi));
              resetSegInd(seg);
            }
            fillQuickCats();
          }
          if (!quickCatManual) {
            var sel = $('qCategory');
            if (sel && sel.value !== hit.cat) { sel.value = hit.cat; paintSelect(sel); fillQuickSubs(); }
          }
        }
      });
      /* 备注失焦 / 回车：自动把末尾数字抽成金额 */
      boardEl.addEventListener('focusout', function (e) {
        if (e.target && e.target.id === 'qNote') quickParseAmount();
      });
      boardEl.addEventListener('keydown', function (e) {
        if (!e.target || e.target.id !== 'qNote') return;
        /* 有弹窗盖着时交给全局键盘逻辑（确认框 Enter = 删除），别在这里抢 */
        var mb = $('modalBackdrop'), cb = $('confirmBackdrop');
        if ((mb && !mb.hidden) || (cb && !cb.hidden)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          if (quickParseAmount()) { var a = $('qAmount'); if (a) a.focus(); }
          else { var f = $('quickEntryForm'); if (f) f.requestSubmit ? f.requestSubmit() : submitQuick({ preventDefault: function () {} }); }
        }
      });
      boardEl.addEventListener('change', function (e) {
        if (e.target && e.target.id === 'qCategory') { quickCatManual = true; paintSelect($('qCategory')); fillQuickSubs(); }
        if (e.target && e.target.id === 'qSub') paintSelect($('qSub'));
        if (e.target && e.target.id === 'fSub') paintSelect($('fSub'));
      });
      boardEl.addEventListener('click', function (e) {
        if (e.target.closest && e.target.closest('#weightClear')) { clearWeight(); return; }
        if (e.target.closest && e.target.closest('[data-focus-weight]')) {
          var wi = $('weightInput');
          if (wi) { wi.focus(); if (wi.select) wi.select(); }
        }
      });
    }

    /* 点击波纹 */
    document.addEventListener('pointerdown', function (e) {
      var btn = e.target.closest('.btn, .icon-btn, .mini-btn');
      if (!btn) return;
      var r = btn.getBoundingClientRect();
      var s = Math.max(r.width, r.height);
      var span = document.createElement('span');
      span.className = 'ripple';
      span.style.width = span.style.height = s + 'px';
      span.style.left = (e.clientX - r.left - s / 2) + 'px';
      span.style.top = (e.clientY - r.top - s / 2) + 'px';
      btn.appendChild(span);
      setTimeout(function () { if (span.parentNode) span.parentNode.removeChild(span); }, 640);
    });

    window.addEventListener('resize', debounce(function () {
      resizeAll();
      renderCharts(state.view);
      /* 每格能放几条随高度变，窗口一变就得重排棋盘 */
      if (state.view === 'calendar') renderBoard();
    }, 160));
  }

  /* 单击格子 = 就地记一笔（弹出框，日期预填），双击格子 = 进当日明细。
     判窗压到 110ms —— 比一帧慢、比一次双击的间隔快，手指抬起后弹框基本同时到。
     真正的双击靠两处兜住：第二次 pointerdown 一落就直接撤掉挂起的弹框（快双击不闪），
     以及 dblclick 里把「刚刚就是这一格弹出来的」框收回（慢双击也不留残影）。 */
  var CELL_TAP_MS = 110;
  var CELL_TAP_FRESH = 450;
  var cellTapTimer = 0, openByTap = { key: '', t: 0 };
  function queueCellAdd(key) {
    if (cellTapTimer) clearTimeout(cellTapTimer);
    cellTapTimer = setTimeout(function () {
      cellTapTimer = 0;
      openByTap = { key: key, t: Date.now() };
      openModal(null, key, 'cell');
    }, CELL_TAP_MS);
  }
  function cancelCellAdd() {
    if (cellTapTimer) { clearTimeout(cellTapTimer); cellTapTimer = 0; }
  }
  /* 双击落地：撤挂起项，顺手把可能已经弹出来的那一格收回，再跳日 */
  function absorbDoubleTap(key) {
    cancelCellAdd();
    var bd = $('modalBackdrop');
    if (bd && !bd.hidden && openByTap.key === key && Date.now() - openByTap.t < CELL_TAP_FRESH) closeModal();
    openByTap = { key: '', t: 0 };
  }

  /* ---------------- 翻页：整页推走，下一页跟着顶进来 ----------------
     v1.0.44 那版是「淡出 130ms → 换内容 → 淡入 240ms」：位移只有 30px，
     观感就是滑了一点点、内容忽然没了、又忽然出来 —— 你说的「闪一下」。
     现在是真翻页：旧页连内容一起做成一张绝对定位的副本（ghost）压在原位，
     新内容先渲染在屏幕外，然后两层同一时长、同一条缓动、同时平移一整页高度
     （年历 / 月历竖着推，周历 / 天横着推）。中途没有任何透明度变化、
     没有内容交换的瞬间，所以不存在闪。 */
  var TURN_MS = 460;            /* 一整页滑完的时长，期间不再接新的翻页 */
  /* 尾段过冲一点再收回：看着就是滑到位后轻轻弹一下，不是硬停 */
  var TURN_EASE = 'cubic-bezier(.22, 1.12, .36, 1)';
  var WHEEL_TRIGGER = 80;       /* 滚轮攒够这么多像素算一格 */
  var turnLock = 0, turnTimer = 0, ptGhost = null;
  var wheelAcc = 0, wheelDir = 0, wheelQuiet = 0;

  function softTarget() {
    var s = state.scale;
    return s === 'year' ? $('calYearBoard')
      : s === 'month' ? $('calGrid')
      : s === 'week' ? $('calWeekGrid') : $('calDayBoard');
  }

  /* 把翻页留下的东西全收掉：ghost 摘掉、内联位移清空、旧类名也擦一遍
     （换粒度那一瞬间，正在动的可能是上一块棋盘）。 */
  function ptSettle(el) {
    if (ptGhost && ptGhost.parentNode) ptGhost.parentNode.removeChild(ptGhost);
    ptGhost = null;
    [el, $('calGrid'), $('calWeekGrid'), $('calDayBoard'), $('calYearBoard')].forEach(function (n) {
      if (!n) return;
      n.classList.remove('pt-out', 'pt-in');
      n.style.transition = '';
      n.style.transform = '';
      n.style.willChange = '';
    });
  }

  function softReset() {
    if (turnTimer) { clearTimeout(turnTimer); turnTimer = 0; }
    if (wheelQuiet) { clearTimeout(wheelQuiet); wheelQuiet = 0; }
    turnLock = 0; wheelAcc = 0; wheelDir = 0;
    ptSettle(softTarget());
  }

  /* 一次翻页：旧页整块推出去，新页从另一头滑进来。
     dir > 0 是往后翻（下一月 / 下一周）。轴由 turnVertical 决定。 */
  function turnVertical() {
    /* v1.0.62 桌面四档统一走上下；v1.0.98 手机端全改左右。
       v1.0.100：周历也改左右 —— 周历一行就是一整周，左右推才和
       "上一周 / 下一周"的方向一致；上下推像在翻页而不像在挪时间。
       年 / 月仍保持上下（一年一行、一月一格，竖着推更贴合格子排列）。 */
    if (state.scale === 'week') return false;
    return !(window.matchMedia && window.matchMedia('(max-width: 760px)').matches);
  }

  function pageTurn(dir) {
    var el = softTarget();
    if (!el) { shiftCalStep(dir); return; }
    if (turnTimer) { clearTimeout(turnTimer); turnTimer = 0; }
    ptSettle(el);

    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) { shiftCalStep(dir); return; }

    var vert = turnVertical();
    var w = el.offsetWidth, h = el.offsetHeight;
    var size = vert ? h : w;
    if (!size) { shiftCalStep(dir); return; }

    /* 旧页副本：绝对定位盖在原位，接着自己滑走 */
    var host = el.offsetParent || el.parentNode;
    var ghost = el.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.removeAttribute('hidden');
    Array.prototype.forEach.call(ghost.querySelectorAll('[id]'), function (n) { n.removeAttribute('id'); });
    ghost.setAttribute('aria-hidden', 'true');
    ghost.className = el.className + ' pt-ghost';
    ghost.style.cssText = 'position:absolute;left:' + el.offsetLeft + 'px;top:' + el.offsetTop + 'px;' +
      'width:' + w + 'px;height:' + h + 'px;margin:0;pointer-events:none;z-index:1;' +
      'transform:translate3d(0,0,0);will-change:transform;';
    host.appendChild(ghost);
    ptGhost = ghost;

    /* 终点：旧页 = ±一整页；新页起点 = 反方向一整页（此刻屏外，看不见） */
    var out = dir > 0 ? -size : size;
    var push = function (px) { return vert ? 'translate3d(0,' + px + 'px,0)' : 'translate3d(' + px + 'px,0,0)'; };

    el.style.transition = 'none';
    el.style.willChange = 'transform';
    el.style.transform = push(-out);
    void el.offsetWidth;

    /* 新内容在屏幕外渲染好 —— 换内容这一步不留任何视觉痕迹 */
    shiftCalStep(dir);

    var run = function () {
      var tf = 'transform ' + TURN_MS + 'ms ' + TURN_EASE;
      ghost.style.transition = tf;
      el.style.transition = tf;
      ghost.style.transform = push(out);
      el.style.transform = 'translate3d(0,0,0)';
      turnTimer = setTimeout(function () {
        turnTimer = 0;
        ptSettle(el);
      }, TURN_MS + 60);
    };
    if (window.requestAnimationFrame) {
      requestAnimationFrame(function () { requestAnimationFrame(run); });
    } else {
      run();
    }
  }

  /* 箭头 / ← →：一次点击就是一次翻页 */
  function softStep(dir) {
    closeCmp();
    if (turnLock && Date.now() < turnLock) return;
    turnLock = Date.now() + TURN_MS;
    pageTurn(dir);
  }

  /* 滚轮：攒够一格翻一次。翻页那 300ms 里再来的滚轮直接丢掉 ——
     一次手势就是一页；长按着滚也只是一页页翻完，绝不叠着跳。 */
  function softWheel(d) {
    if (!d) return;
    var dir = d > 0 ? 1 : -1;
    if (wheelDir && dir !== wheelDir) wheelAcc = 0;
    wheelDir = dir;
    wheelAcc += d;
    if (wheelQuiet) clearTimeout(wheelQuiet);
    wheelQuiet = setTimeout(function () { wheelQuiet = 0; wheelAcc = 0; wheelDir = 0; }, 240);
    if (Math.abs(wheelAcc) < WHEEL_TRIGGER) return;
    wheelAcc = 0;
    if (turnLock && Date.now() < turnLock) return;
    turnLock = Date.now() + TURN_MS;
    pageTurn(dir);
  }

  /* 滚轮落在可滚动的子容器（天页左栏表单、下拉列表等）里时，
     先看它自己还能不能沿这个方向滚 —— 能滚就让它滚，别抢走翻页；
     已经滚到边界了再把事件交给日历翻页。这样表单再长也不会被滚轮跳过。 */
  function keepsNativeScroll(target, root, dy) {
    var n = target && target.nodeType === 1 ? target : null;
    while (n && n !== root) {
      var st = window.getComputedStyle ? getComputedStyle(n) : null;
      var oy = st && st.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && n.scrollHeight > n.clientHeight + 2) {
        var max = n.scrollHeight - n.clientHeight;
        if ((dy < 0 && n.scrollTop > 1) || (dy > 0 && n.scrollTop < max - 1)) return true;
      }
      n = n.parentElement;
    }
    return false;
  }

  function bindWheelPaging() {
    [
      { el: $('calGrid'), skip: '' },
      { el: $('calWeekGrid'), skip: '' },
      { el: $('calDayBoard'), skip: '' },  /* 左栏表单：能滚就滚，到边界再翻页（见 keepsNativeScroll） */
      { el: $('calYearBoard'), skip: '' }           /* 年历：滚轮直接换年份 */
    ].forEach(function (z) {
      if (!z.el) return;
      z.el.addEventListener('wheel', function (e) {
        if (state.view !== 'calendar') return;
        if (!$('modalBackdrop').hidden || !$('confirmBackdrop').hidden) return;
        if (dp.open || cmpOpen || (window.QZ && window.QZ.pickOpen && window.QZ.pickOpen())) return;
        if (z.skip && e.target.closest && e.target.closest(z.skip)) return;
        /* 横着滚认横、竖着滚认竖：鼠标滚轮和触控板两个方向都吃得下 */
        var raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (!raw) return;
        /* 顺序要紧：先判断「内部还能滚」再 preventDefault。
           否则就算决定放行，浏览器的原生滚动也已经被我们拦掉了。 */
        if (keepsNativeScroll(e.target, z.el, raw)) return;
        e.preventDefault();
        /* 统一成像素：按行滚的老设备 ×16，按页滚的 ×320 */
        var d = raw;
        if (e.deltaMode === 1) d = raw * 16;
        else if (e.deltaMode === 2) d = raw * 320;
        softWheel(d);
      }, { passive: false });
    });
  }

  /* v1.0.98 · 手机端左右滑动翻页
     ----------------------------------------------------------------
     翻页原本只有箭头、← →、滚轮三个入口，手机上都没有。现在四块棋盘都认
     横向手势：按下记起点，横向够 48px 且明显压过纵向就记一次，松手翻一页
     （左滑 = 下一段，右滑 = 上一段）。翻页本身复用 softStep / pageTurn，
     和箭头、滚轮同一套动效与 460ms 的锁，不会连滑连跳。

     用 touch 事件而不是 PointerEvent：实测在 touch-action:pan-y 的容器上，
     浏览器会在第一帧 pointermove 之后立刻补一个 pointercancel 把手势接管，
     pointerup 根本不来；touchstart/move/end 三个却完整派发。桌面没有 touch
     事件，天然不会干扰鼠标拖选。

     三条护栏：
       1. 竖向手势直接放行给页面滚动（配合 CSS 的 touch-action: pan-y），
          年历 / 天页照样能上下滚；
       2. 周视图原先在手机上是 7 列横滚，和「左右滑翻页」抢同一个手势；
          手机档把它改成 2 列 × 4 行的网格（见 styles.css），四档就都能
          一视同仁地左右滑翻页，不必再按 scrollWidth 猜边界；
       3. 手势尾随的那次合成 click 要吃掉，否则滑过日历格会顺手「记一笔」。
          守卫挂在 document 上而不是棋盘上 —— 翻页会重绘棋盘内容，挂在
          棋盘上的标记会跟着丢。 */
  var swipeGuardUntil = 0;
  function bindSwipePaging() {
    var SWIPE_MIN = 48, SWIPE_MAX_MS = 900;
    function point(e, isEnd) {
      var list = isEnd ? e.changedTouches : e.touches;
      return list && list[0] ? list[0] : null;
    }
    ['calGrid', 'calWeekGrid', 'calDayBoard', 'calYearBoard'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      var st = null;
      el.addEventListener('touchstart', function (e) {
        if (state.view !== 'calendar') return;
        if (dp.open || cmpOpen || !$('modalBackdrop').hidden || !$('confirmBackdrop').hidden) return;
        var t = e.target, p = point(e, false);
        if (!p) return;
        if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
        if (t && t.closest && t.closest('.seg, .ui-sel, .nav-more-sheet, .cal-more')) return;
        st = { x: p.clientX, y: p.clientY, t: Date.now(), horiz: false };
      }, { passive: true });
      el.addEventListener('touchmove', function (e) {
        if (!st) return;
        var p = point(e, false); if (!p) return;
        var dx = p.clientX - st.x, dy = p.clientY - st.y;
        /* 竖向为主就放行，别抢页面滚动 */
        if (Math.abs(dy) > Math.abs(dx) * 1.2) return;
        if (Math.abs(dx) < 12) return;
        st.horiz = true;
        if (e.cancelable) e.preventDefault();
      }, { passive: false });
      el.addEventListener('touchend', function (e) {
        if (!st) return;
        var s = st; st = null;
        if (!s.horiz) return;
        var p = point(e, true); if (!p) return;
        var dx = p.clientX - s.x;
        if (Math.abs(dx) < SWIPE_MIN || Date.now() - s.t > SWIPE_MAX_MS) return;
        swipeGuardUntil = Date.now() + 420;
        softStep(dx < 0 ? 1 : -1);
      }, { passive: true });
      el.addEventListener('touchcancel', function () { st = null; }, { passive: true });
    });
    document.addEventListener('click', function (e) {
      if (Date.now() < swipeGuardUntil) { e.stopPropagation(); e.preventDefault(); }
    }, true);
  }


  function jumpFromKpi(kind) {
    if (kind === 'income') { jumpToDetail({ reset: true, type: 'income', label: '已筛选：全部收入' }); return; }
    if (kind === 'expense') { jumpToDetail({ reset: true, type: 'expense', label: '已筛选：全部支出' }); return; }
    if (kind === 'rate') { setView('overview'); toast('已打开统计', 'info'); return; }
    jumpToDetail({ reset: true, label: '已跳转日历' });
  }

  /* ---------------- 手机筛选折叠 ---------------- */
  function collapseFiltersOnMobile() {
    var box = $('ctFilters'), btn = $('ctFilterToggle');
    if (!box || !btn || !window.matchMedia || !window.matchMedia('(max-width: 760px)').matches) return;
    box.classList.add('is-collapsed');
    btn.setAttribute('aria-expanded', 'false');
    btn.classList.remove('is-on');
  }
  function bindFilterCollapse() {
    var box = $('ctFilters'), btn = $('ctFilterToggle');
    if (!box || !btn) return;
    var mq = window.matchMedia ? window.matchMedia('(max-width: 760px)') : null;
    function set(collapsed) {
      box.classList.toggle('is-collapsed', !!collapsed);
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.classList.toggle('is-on', !collapsed);
      requestAnimationFrame(resizeAll);
    }
    set(!!(mq && mq.matches));
    btn.addEventListener('click', function () { set(!box.classList.contains('is-collapsed')); });
    if (mq) {
      if (mq.addEventListener) mq.addEventListener('change', function (e) { set(e.matches); });
      else if (mq.addListener) mq.addListener(function (e) { set(e.matches); });
    }
  }

  /* ---------------- 启动 ---------------- */
  /* 未连接时的整屏门禁：主内容区一块说明，按钮直接开云同步面板。
     页面结构上不是「数据藏起来了」，而是根本没有数据可渲染。 */
  var lockShown = false;
  function showLockGate(pulse) {
    var el = $('lockGate');
    if (!el) return;
    if (!lockShown) {
      lockShown = true;
      el.hidden = false;
      requestAnimationFrame(function () { el.classList.add('is-on'); });
      var b = $('lockConnect');
      if (b) b.addEventListener('click', function () {
        var s = $('syncBtn');
        if (s) { s.click(); return; }
        if (window.QZSync && window.QZSync.open) window.QZSync.open();
      });
    }
    if (pulse) {
      el.classList.remove('is-nudge');
      void el.offsetWidth;
      el.classList.add('is-nudge');
    }
  }
  /* 全局悬浮提示：接管原生 title 与动态图表的 data-tip。
     气泡固定在鼠标上方、pointer-events:none，永远不会被光标挡住。

     v1.0.98：触屏点一下会补发 mouseover，却不会补发 mouseout —— 气泡就
     一直挂在屏幕上。实测在手机上点「上一段」箭头，提示「上一段（←）」
     停留不消失，之后点的每个控件都叠一层。现在按下时认出非鼠标指针就
     先收掉气泡，并压住随后 900ms 内那一串合成 mouse 事件；touchstart
     给没有 PointerEvent 的老浏览器兜底。桌面 hover 完全不受影响。 */
  function bindHoverTip() {
    var tip = $('hoverTip');
    if (!tip) return;
    var active = null, suppressUntil = 0;
    function place(x, y) {
      var w = tip.offsetWidth || 160, h = tip.offsetHeight || 34;
      var px = Math.max(w / 2 + 8, Math.min(window.innerWidth - w / 2 - 8, x));
      var py = Math.max(h + 10, y - 14);
      tip.style.left = px + 'px';
      tip.style.top = py + 'px';
    }
    function dismiss() {
      if (active && active.__nativeTip) {
        active.setAttribute('title', active.__nativeTip);
        active.__nativeTip = '';
      }
      active = null;
      tip.hidden = true;
    }
    /* 触屏 / 触控笔：按下就收，并压住随后补发的合成 mouseover */
    document.addEventListener('pointerdown', function (e) {
      if (!e.pointerType || e.pointerType === 'mouse') return;
      suppressUntil = Date.now() + 900;
      dismiss();
    }, true);
    document.addEventListener('touchstart', function () {
      suppressUntil = Date.now() + 900;
      dismiss();
    }, { capture: true, passive: true });
    document.addEventListener('mouseover', function (e) {
      if (Date.now() < suppressUntil) return;
      if (!e.target || typeof e.target.closest !== 'function') return;
      var el = e.target.closest('[title], [data-tip]');
      if (!el) return;
      var text = el.getAttribute('data-tip') || el.getAttribute('title') || '';
      if (!text) return;
      if (el.hasAttribute('title')) {
        el.__nativeTip = el.getAttribute('title');
        el.removeAttribute('title');
      }
      active = el;
      tip.textContent = text;
      tip.hidden = false;
      place(e.clientX, e.clientY);
    });
    document.addEventListener('mousemove', function (e) {
      if (active && !tip.hidden) place(e.clientX, e.clientY);
    });
    document.addEventListener('mouseout', function (e) {
      if (!active) return;
      if (e.relatedTarget && active.contains(e.relatedTarget)) return;
      dismiss();
    });
  }

  /* ---------------- 总览：可拖动 / 可缩放的板块布局 ----------------
     12 列栅格，每块记 [列宽, 行高]；拖动改 DOM 顺序，右下角手柄改跨度。
     保存后进 localStorage，并随云同步的 state.json 一起走 —— 换设备拿到
     同一份排布；要固化成默认，把保存下来的 JSON 抄进 DEFAULT_LAYOUT 即可。 */
  var LAYOUT_KEY = 'qingzhang.overview.layout.v1';
  var OV_COLS = 12;
  /* 默认布局：2026-11-16 按发来的 JSON 定版（v3 原值照抄，版本号顶到 4
     让所有旧记录自动作废）。消费日历提到第二位，下面三张图并排，
     社保 / 报销各占半宽 —— 分享给别人打开就是这一张。 */
  var DEFAULT_LAYOUT = {
    v: 19,
    order: ['kpi', 'annual', 'calheat', 'trend', 'donut', 'balance', 'priciest', 'weight', 'stack', 'top',
      'cubestats', 'cubeyear', 'cubetype',
      'cubebrand', 'cubeprice', 'compyear', 'compprov', 'compprice',
      'salary', 'reimb'],
    spans: {
      /* v1.9.1：趋势卡 4x6 时表头占 78、小结占 73，画布只剩 136px —— 12 根柱子
         挤在里面读不出高低。加高到 8 行，画布回到 250 上下。 */
      kpi: [12, 3], annual: [12, 18], calheat: [12, 7],
      /* v1.12.12：每行跨度之和必须正好 12，否则 dense 流会在行尾留半格空洞。
         行 1 = 趋势 8 + (构成 4 / 结余 4 上下叠)；行 2 = 4+4+4；行 3 = 走势整行。
         v1.15.4：构成改成整行（12 列）× 11 行的月度交叉表 —— 12 个月一次看全，
         每格塞得下 16px 金额 + 色条 + 占比；结余仍是 4 行，dense 流会自动补排。 */
      trend: [8, 9], donut: [12, 11], balance: [4, 4],
      /* v1.15.1：体重图从柱子换成折线 + 面积后，6 行只剩 214px 画布，
         折线的起落被压平；加到 7 行，多出 58px，线条才舒展开。 */
      priciest: [4, 6], weight: [4, 7], top: [4, 6],
      stack: [12, 7],
      cubestats: [12, 3],
      cubeyear: [6, 5], cubetype: [6, 5],
      cubebrand: [4, 5], cubeprice: [4, 5], compyear: [4, 5],
      compprov: [6, 5], compprice: [6, 5],
      /* 末尾两张等高：报销矮一截时右下会空出一大块，比留白更刺眼 */
      salary: [6, 15], reimb: [6, 15]
    }
  };
  var ovGrid = null, ovEditing = false;
  var OV_CHART_IDS = {
    chartTrend: 'trend', chartDonut: 'donut', chartBalance: 'balance',
    chartCalendar: 'calheat', chartStack: 'stack',
    chartTop: 'top', chartWeight: 'weight'
  };
  function ovIdOf(el) {
    if (el.getAttribute && el.getAttribute('data-oid')) return el.getAttribute('data-oid');
    var c = el.querySelector('.chart[id]');
    if (c) return OV_CHART_IDS[c.id] || c.id;
    if (el.classList.contains('stat-strip')) return 'kpi';
    return 'p' + Math.random().toString(36).slice(2, 7);
  }
  function ovTitleOf(el) {
    var h = el.querySelector('h3, h2');
    if (h) return h.textContent.trim();
    if (el.classList.contains('stat-strip')) return '收支总览';
    return '板块';
  }
  function validLayout(L) {
    return !!(L && L.v === 19 && Array.isArray(L.order) && L.spans && typeof L.spans === 'object');
  }
  function readLayout() {
    try { var o = JSON.parse(localStorage.getItem(LAYOUT_KEY)); if (validLayout(o)) return o; } catch (e) { /* noop */ }
    return null;
  }
  function writeLayout(L) {
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(L)); } catch (e) { /* noop */ }
  }
  function setOvSpan(el, w, h) {
    el.dataset.ovW = String(w);
    el.dataset.ovH = String(h);
    el.style.gridColumn = 'span ' + w;
    el.style.gridRow = 'span ' + h;
  }
  function collectLayout() {
    var L = { v: 19, order: [], spans: {} };
    if (!ovGrid) return L;
    Array.prototype.forEach.call(ovGrid.children, function (el) {
      if (!el.classList || !el.classList.contains('ov-panel')) return;
      var id = el.dataset.ovId;
      L.order.push(id);
      L.spans[id] = [Number(el.dataset.ovW) || 12, Number(el.dataset.ovH) || 6];
    });
    return L;
  }
  function applyLayout(L) {
    if (!ovGrid || !validLayout(L)) return;
    /* v1.15.1：旧布局里体重卡还是默认 6 行时，升到 7 行给折线让出高度。
       用户自己拖过高度的原样保留，云同步下来的布局也走这一条。 */
    if (L.spans && Array.isArray(L.spans.weight) && Number(L.spans.weight[1]) === 6) {
      L.spans.weight = [Number(L.spans.weight[0]) || 4, 7];
    }
    /* v1.15.4～1.15.5：构成卡从 4×6 长到整行 12×11 —— 月度交叉表要一次看全 12 个月，
       每格还得塞得下 16px 的完整金额 + 色条 + 占比，4 列宽只能横滚着找月份。
       只迁移「还是旧默认尺寸」的布局，用户自己拖过的宽度 / 高度原样保留。 */
    if (L.spans && Array.isArray(L.spans.donut) &&
      Number(L.spans.donut[0]) === 4 &&
      (Number(L.spans.donut[1]) === 5 || Number(L.spans.donut[1]) === 6)) {
      L.spans.donut = [12, 11];
    }
    /* v1.24.0：「年度总结」是新板块，老布局里没有它 —— 插到 kpi 后面常驻，
       尺寸走 DEFAULT_LAYOUT.spans.annual，其余板块的相对顺序原样保留 */
    if (Array.isArray(L.order) && L.order.indexOf('annual') < 0) {
      var ki = L.order.indexOf('kpi');
      L.order.splice(ki >= 0 ? ki + 1 : 0, 0, 'annual');
    }
    /* v1.25.0：年度总结加了收支极值与固定支出，老默认跨度 [12,10] 升级到 [12,18] */
    if (L.spans && Array.isArray(L.spans.annual) && Number(L.spans.annual[0]) === 12 && Number(L.spans.annual[1]) === 10) {
      L.spans.annual = [12, 18];
    }
    var byId = {}, i;
    Array.prototype.forEach.call(ovGrid.children, function (el) {
      if (el.dataset && el.dataset.ovId) byId[el.dataset.ovId] = el;
    });
    for (i = 0; i < L.order.length; i++) {
      var el = byId[L.order[i]];
      if (!el) continue;
      ovGrid.appendChild(el);
      delete byId[L.order[i]];
    }
    Object.keys(byId).forEach(function (id) { ovGrid.appendChild(byId[id]); });
    Array.prototype.forEach.call(ovGrid.children, function (el) {
      /* 存下来的旧布局里没有这个板块时，退回注册表里的默认尺寸，
         而不是一律 [12,6] —— 否则新板块第一次出现会被压扁 */
      var sp = (L.spans && L.spans[el.dataset.ovId]) ||
        (DEFAULT_LAYOUT.spans && DEFAULT_LAYOUT.spans[el.dataset.ovId]) || [12, 6];
      setOvSpan(el,
        Math.max(3, Math.min(OV_COLS, Number(sp[0]) || 12)),
        Math.max(1, Math.min(20, Number(sp[1]) || 6)));
    });
    requestAnimationFrame(resizeAll);
  }
  function initOverviewLayout() {
    var view = $('view-overview');
    if (!view) return;
    var grid = document.createElement('div');
    grid.className = 'ov-grid';
    grid.id = 'overviewGrid';
    var panels = [], wrappers = [];
    Array.prototype.slice.call(view.children).forEach(function (node) {
      if (!node.classList) return;
      if (node.id === 'ovToolbar') return;
      if (node.classList.contains('chart-grid')) {
        wrappers.push(node);
        Array.prototype.slice.call(node.children).forEach(function (c) { panels.push(c); });
      } else panels.push(node);
    });
    panels.forEach(function (el) {
      el.classList.add('ov-panel');
      el.dataset.ovId = ovIdOf(el);
      var grip = document.createElement('button');
      grip.type = 'button';
      grip.className = 'ov-grip';
      grip.dataset.ovDrag = '1';
      grip.title = '拖动调整位置';
      grip.setAttribute('aria-label', '拖动调整「' + ovTitleOf(el) + '」的位置');
      grip.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>';
      var rz = document.createElement('span');
      rz.className = 'ov-resize';
      rz.dataset.ovResize = '1';
      rz.title = '拖动调整大小';
      el.appendChild(grip);
      el.appendChild(rz);
      grid.appendChild(el);
    });
    wrappers.forEach(function (w) { if (w.parentNode) w.parentNode.removeChild(w); });
    view.appendChild(grid);
    ovGrid = grid;
    applyLayout(validLayout(state.layout) ? state.layout : DEFAULT_LAYOUT);
    /* #13/#17 用途分区：给卡片打 group 属性，顶部细条按组染色。
       不插入额外节点，避免打乱 ovGrid.children 的拖拽顺序。 */
    var GROUPS = {
      kpi: 'money', annual: 'money', calheat: 'life', trend: 'money', donut: 'money', balance: 'money',
      priciest: 'money', weight: 'life', stack: 'money', top: 'money',
      cubestats: 'cube', cubeyear: 'cube', cubetype: 'cube',
      cubebrand: 'cube', cubeprice: 'cube', compyear: 'cube', compprov: 'cube', compprice: 'cube',
      salary: 'finance', reimb: 'finance'
    };
    Array.prototype.forEach.call(grid.querySelectorAll('.ov-panel'), function (el) {
      var g = GROUPS[el.dataset.ovId] || 'money';
      el.dataset.ovGroup = g;
    });
    bindOverviewEditor();
    bindCubeFold();
  }
  /* #13 魔方板块折叠：给 view 加 class，CSS 隐藏 cube 组卡片。
     只改显隐，不动 DOM 顺序，布局保存不受影响。 */
  function bindCubeFold() {
    var btn = $('ovCubeFold'), view = $('view-overview');
    if (!btn || !view) return;
    btn.addEventListener('click', function () {
      var on = view.classList.toggle('is-cube-folded');
      btn.setAttribute('aria-pressed', String(on));
      btn.querySelector('span').textContent = on ? '展开魔方' : '魔方板块';
      toast(on ? '魔方板块已收起' : '魔方板块已展开', 'info');
      requestAnimationFrame(resizeAll);
    });
  }
  function bindOverviewEditor() {
    var editBtn = $('ovEditBtn'), saveBtn = $('ovSaveBtn'), resetBtn = $('ovResetBtn'),
      copyBtn = $('ovCopyBtn'), hint = $('ovHint');
    if (editBtn) editBtn.addEventListener('click', function () {
      ovEditing = !ovEditing;
      var view = $('view-overview');
      if (view) view.classList.toggle('is-editing', ovEditing);
      editBtn.setAttribute('aria-pressed', String(ovEditing));
      editBtn.classList.toggle('is-on', ovEditing);
      [saveBtn, resetBtn, copyBtn].forEach(function (b) { if (b) b.hidden = !ovEditing; });
      if (hint) hint.textContent = ovEditing
        ? '拖左上角手柄换位置，拖右下角改大小，排好点「保存布局」'
        : '点「排列布局」可自由调整各板块的位置与大小';
      /* #14 编辑模式：给每块打上名字，拖的时候看得出手里是哪张卡 */
      var panels = document.querySelectorAll('#view-overview .ov-panel');
      Array.prototype.forEach.call(panels, function (el) {
        var tag = el.querySelector('.ov-name-tag');
        if (!tag) { tag = document.createElement('span'); tag.className = 'ov-name-tag'; el.appendChild(tag); }
        tag.textContent = ovTitleOf(el);
      });
      requestAnimationFrame(resizeAll);
    });
    if (saveBtn) saveBtn.addEventListener('click', function () {
      var L = collectLayout();
      L.savedAt = new Date().toISOString();
      state.layout = L;
      writeLayout(L);
      saveStore();                 /* 触发云同步钩子，layout 随 state.json 一起推走 */
      if (window.QZSync && QZSync.flush) QZSync.flush();   /* 立即推，关页也不丢 */
      toast('布局已保存，并已加入云同步', 'success');
    });
    if (resetBtn) resetBtn.addEventListener('click', function () {
      state.layout = null;
      try { localStorage.removeItem(LAYOUT_KEY); } catch (e) { /* noop */ }
      applyLayout(DEFAULT_LAYOUT);
      saveStore();
      toast('已恢复默认布局', 'info');
    });
    if (copyBtn) copyBtn.addEventListener('click', function () {
      var txt = JSON.stringify(collectLayout());
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(
          function () { toast('布局代码已复制', 'success'); },
          function () { window.prompt('复制这段布局代码', txt); });
      } else window.prompt('复制这段布局代码', txt);
    });
    bindOvPointer();
  }
  /* 指针拖拽：ghost 跟随光标，落点用 elementFromPoint 找目标板块，
     插入前/后由光标相对目标中心决定；缩放按栅格列宽与行高换算跨度。 */
  function bindOvPointer() {
    if (!ovGrid) return;
    var act = null, ghost = null;
    function clearTargets() {
      Array.prototype.forEach.call(ovGrid.querySelectorAll('.is-drop-target'),
        function (x) { x.classList.remove('is-drop-target'); });
    }
    function moveGhost(e) {
      if (!ghost || !act) return;
      ghost.style.left = (e.clientX - act.ox) + 'px';
      ghost.style.top = (e.clientY - act.oy) + 'px';
    }
    /* 页面很长：拖到视口上下边缘时自动滚，才能把底部的板块搬到顶上 */
    function updateTarget(e) {
      clearTargets();
      act.target = null;
      var under = document.elementFromPoint(e.clientX, e.clientY);
      var t = under && under.closest ? under.closest('.ov-panel') : null;
      if (t && t !== act.panel && t.parentNode === ovGrid) {
        t.classList.add('is-drop-target');
        act.target = t;
        var tr = t.getBoundingClientRect();
        var midY = tr.top + tr.height / 2, midX = tr.left + tr.width / 2;
        act.after = e.clientY > midY || (Math.abs(e.clientY - midY) < tr.height / 3 && e.clientX > midX);
      }
    }
    function autoScroll() {
      if (!act || act.mode !== 'drag') return;
      var y = act.lastY || 0;
      if (y > window.innerHeight - 72) window.scrollBy(0, 16);
      else if (y < 72 && window.scrollY > 0) window.scrollBy(0, -16);
      if (act.lastX !== undefined) updateTarget({ clientX: act.lastX, clientY: act.lastY });
      act.scrollTimer = setTimeout(autoScroll, 16);
    }
    function onDown(e) {
      if (!ovEditing || !e.target || typeof e.target.closest !== 'function') return;
      var g = e.target.closest('[data-ov-drag]'), r = e.target.closest('[data-ov-resize]');
      if (!g && !r) return;
      var panel = (g || r).closest('.ov-panel');
      if (!panel) return;
      e.preventDefault();
      var rect = panel.getBoundingClientRect();
      if (g) {
        ghost = document.createElement('div');
        ghost.className = 'ov-ghost';
        ghost.textContent = ovTitleOf(panel);
        ghost.style.width = rect.width + 'px';
        ghost.style.height = rect.height + 'px';
        document.body.appendChild(ghost);
        panel.classList.add('is-drag-src');
        act = {
          mode: 'drag', panel: panel, ox: e.clientX - rect.left, oy: e.clientY - rect.top,
          lastX: e.clientX, lastY: e.clientY, scrollTimer: null
        };
        moveGhost(e);
        autoScroll();
      } else {
        var gr = ovGrid.getBoundingClientRect(), cs = window.getComputedStyle(ovGrid);
        var gap = parseFloat(cs.columnGap) || 12;
        var colU = (gr.width - gap * (OV_COLS - 1)) / OV_COLS + gap;
        var rowU = (parseFloat(cs.gridAutoRows) || 46) + (parseFloat(cs.rowGap) || 12);
        panel.classList.add('is-resizing');
        act = {
          mode: 'resize', panel: panel, x: e.clientX, y: e.clientY, colU: colU, rowU: rowU,
          w: Number(panel.dataset.ovW) || 12, h: Number(panel.dataset.ovH) || 6
        };
      }
      document.body.classList.add('is-ov-dragging');
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    }
    function onMove(e) {
      if (!act) return;
      if (act.mode === 'drag') {
        act.lastX = e.clientX; act.lastY = e.clientY;
        moveGhost(e);
        updateTarget(e);
      } else {
        var dw = Math.round((e.clientX - act.x) / act.colU);
        var dh = Math.round((e.clientY - act.y) / act.rowU);
        setOvSpan(act.panel,
          Math.max(3, Math.min(OV_COLS, act.w + dw)),
          Math.max(2, Math.min(18, act.h + dh)));
        requestAnimationFrame(resizeAll);
      }
    }
    function onUp() {
      if (!act) return;
      if (act.scrollTimer) clearTimeout(act.scrollTimer);
      if (act.mode === 'drag' && act.target) {
        var t = act.target, p = act.panel;
        try {
          if (act.after) t.parentNode.insertBefore(p, t.nextSibling);
          else t.parentNode.insertBefore(p, t);
        } catch (err) { /* 目标已脱离 DOM 时忽略 */ }
      }
      if (act.panel) act.panel.classList.remove('is-drag-src', 'is-resizing');
      if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
      ghost = null;
      clearTargets();
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.body.classList.remove('is-ov-dragging');
      act = null;
      requestAnimationFrame(resizeAll);
    }
    /* v1.11.6 #10：双击卡片进入聚焦（占满视口），再双击 / Esc / 点遮罩退出。
       编辑模式下的手柄有自己的 pointerdown，这里用 dblclick + ovEditing 守卫避开。 */
    /* renderAll 会重建网格并再走一次这里：遮罩只建一个，否则多个同 id 叠着 */
    var focusBack = document.getElementById('ovFocusBack');
    if (!focusBack) {
      focusBack = document.createElement('div');
      focusBack.className = 'ov-focus-back';
      focusBack.id = 'ovFocusBack';
      focusBack.hidden = true;
      document.body.appendChild(focusBack);
    }
    function closeFocus() {
      /* 不能只查 ovGrid：renderAll() 会重建网格并再绑一次事件，
         旧闭包里的 ovGrid 已脱离文档，Esc 就会「清了状态却没退出」。 */
      var cur = document.querySelector('.ov-panel.is-focused');
      if (cur) {
        cur.classList.remove('is-focused');
        var ex = cur.querySelector('.ov-focus-exit');
        if (ex && ex.parentNode) ex.parentNode.removeChild(ex);
      }
      var back = document.getElementById('ovFocusBack');
      if (back) back.hidden = true;
      document.body.classList.remove('ov-focus-on');
      requestAnimationFrame(resizeAll);
    }
    window.__ovCloseFocus = closeFocus;
    if (!focusBack.__qzBound) { focusBack.__qzBound = true; focusBack.addEventListener('click', closeFocus); }
    if (!window.__ovEscBound) {
      window.__ovEscBound = true;
      /* 捕获阶段 + 直接看 DOM：前面那套 Esc 处理器会先 closeModal('esc')，
         若它改了全局状态，冒泡到这里的判断就永远不成立。 */
      window.addEventListener('keydown', function (e) {
        if (e.key !== 'Escape' && e.key !== 'Esc' && e.keyCode !== 27) return;
        if (!document.querySelector('.ov-panel.is-focused')) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        closeFocus();
      }, true);
    }
    if (ovGrid && !ovGrid.__qzFocusBound) { ovGrid.__qzFocusBound = true; ovGrid.addEventListener('dblclick', function (e) {
      if (!e.target || typeof e.target.closest !== 'function') return;
      var panel = e.target.closest('.ov-panel');
      if (!panel || ovEditing) return;
      if (e.target.closest('[data-ov-drag], [data-ov-resize], .ov-name-tag, button')) return;
      if (panel.classList.contains('is-focused')) { closeFocus(); return; }
      var cur = ovGrid.querySelector('.ov-panel.is-focused');
      if (cur) cur.classList.remove('is-focused');
      panel.classList.add('is-focused');
      /* 键盘之外再给一个显式出口，避免任何场景下退不出来 */
      var exit = document.createElement('button');
      exit.type = 'button';
      exit.className = 'ov-focus-exit';
      exit.setAttribute('aria-label', '退出聚焦');
      exit.textContent = '退出 ×';
      exit.addEventListener('click', function (ev) { ev.stopPropagation(); closeFocus(); });
      panel.appendChild(exit);
      focusBack.hidden = false;
      document.body.classList.add('ov-focus-on');
      requestAnimationFrame(function () { requestAnimationFrame(resizeAll); });
    }); }
    ovGrid.addEventListener('pointerdown', onDown);
  }

  /* 所有分段滑块：按住时滑块贴着指针走（软跟随，有重量但不拖沓），
     跨段时照常触发对应按钮；松手后立刻起步冲向目标段，落位前冲过一点再收回。
     最后一段用 easeOutBack —— 起步就是全速，不像 easeInOut 那样先愣一下。
     原生 click 在拖动后吞掉，避免重复触发。 */
  var SEG_CTRLS = [], SEG_DOC_BOUND = false;
  function segDocBind() {
    if (SEG_DOC_BOUND) return;
    SEG_DOC_BOUND = true;
    document.addEventListener('pointermove', function (e) {
      for (var i = 0; i < SEG_CTRLS.length; i++) SEG_CTRLS[i].move(e);
    });
    function allUp() { for (var i = 0; i < SEG_CTRLS.length; i++) SEG_CTRLS[i].up(); }
    document.addEventListener('pointerup', allUp);
    document.addEventListener('pointercancel', allUp);
  }
  function enableSegDrag(el) {
    if (!el || el.dataset.segDrag === '1') return;
    el.dataset.segDrag = '1';
    var act = null, suppress = false, raf = 0;
    var cur = 0, target = 0, unit = 1, pad = 4, trackW = 0;
    var REL_MS = 320, relT0 = 0, relFrom = 0, relTo = 0, releasing = false;

    function indEl() { return el.querySelector('.seg-ind'); }
    function btns() { return Array.prototype.slice.call(el.querySelectorAll('button')); }
    function activeIdx() {
      var k = 0;
      btns().forEach(function (b, i) { if (b.classList.contains('is-active')) k = i; });
      return k;
    }
    function metrics() {
      var r = el.getBoundingClientRect(), bs = btns();
      pad = parseFloat(getComputedStyle(el).paddingLeft) || 4;
      unit = Math.max(1, (r.width - pad * 2) / Math.max(1, bs.length));
      trackW = unit * Math.max(0, bs.length - 1);
      return r;
    }
    function idxAt(x) {
      return Math.max(0, Math.min(btns().length - 1, Math.round((x - act.rLeft - pad - unit / 2) / unit)));
    }
    function paint() {
      var n = indEl();
      if (!n) return;
      n.style.transform = 'translateX(' + cur.toFixed(2) + 'px)';
    }
    /* 交还给 CSS：--seg-i 已经停在目标段上，内联一撤就是同一位置，看不出跳变 */
    function releaseTransform() {
      var n = indEl();
      if (!n) return;
      n.dataset.busy = '';
      n.style.transition = '';
      n.style.transform = '';
    }
    /* easeOutBack：t=0 时斜率最大（立刻起步），接近 1 时越过目标再回来。
       c1=1.05 → 过冲约 3.8%，一段 80px 的宽度上冲 3px 左右，够看出来，不夸张。 */
    function easeOutBack(t) {
      var c1 = 1.05, c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }
    function tick(now) {
      if (releasing) {
        var t = Math.min(1, (now - relT0) / REL_MS);
        cur = relFrom + (relTo - relFrom) * easeOutBack(t);
        if (cur < -unit * .14) cur = -unit * .14;
        if (cur > trackW + unit * .14) cur = trackW + unit * .14;
        paint();
        if (t < 1) { raf = requestAnimationFrame(tick); }
        else { cur = relTo; paint(); releaseTransform(); releasing = false; raf = 0; }
        return;
      }
      if (!act) { raf = 0; return; }
      /* v1.0.95：目标位置在每帧里算，不再跟着 pointermove 一事件一算。
         高刷鼠标一秒两百多个 move，逐个改 transform 等于一帧写四五次样式；
         现在只记最后落点（act.px），一帧挪一次。
         0.55 的插值比原来的 0.40 更贴手 —— 快拖时那点滞后会被读成「卡」。 */
      var tx = act.px - act.rLeft - pad - unit / 2;
      target = Math.max(-unit * .12, Math.min(trackW + unit * .12, tx));
      var i = idxAt(act.px);
      if (i >= 0) act.last = i;
      cur += (target - cur) * .55;
      if (cur < -unit * .14) cur = -unit * .14;
      if (cur > trackW + unit * .14) cur = trackW + unit * .14;
      paint();
      if (Math.abs(target - cur) > .2) { raf = requestAnimationFrame(tick); }
      else { cur = target; paint(); raf = 0; }
    }
    function start() { if (!raf) raf = requestAnimationFrame(tick); }

    el.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || btns().length < 2) return;
      /* 上一次拖动留下的"吞掉下一次点击"标记必须在新的手势开始时清掉，
         否则指针在滑块外抬起（没触发 click）时，下一次点击会被无辜吃掉 */
      suppress = false;
      /* 上一段回弹还没走完就再次按下：停住它，从当前位置接着跟手 */
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      releasing = false;
      var n = indEl();
      if (n) { n.dataset.busy = '1'; n.style.transition = 'none'; }
      var r = metrics(), idx = activeIdx();
      cur = target = idx * unit;
      act = { x: e.clientX, y: e.clientY, px: e.clientX, py: e.clientY, rLeft: r.left, last: idx, moved: false };
    });
    function onMove(e) {
      if (!act) return;
      /* v1.0.63：必须真的按着指针才跟随。页面刚加载时若上一手势的 act
         意外残留（门禁遮罩点击 / 合成事件没有配对的 up），纯 hover 也会
         驱动滑块，点一下才恢复 —— 这里用 buttons 守卫彻底挡掉。 */
      if (e.pointerType === 'mouse' && !(e.buttons & 1)) { up(); return; }
      if (!act.moved && Math.abs(e.clientX - act.x) < 4 && Math.abs(e.clientY - act.y) < 4) return;
      if (!act.moved) { act.moved = true; el.classList.add('is-dragging'); }
      /* v1.0.95：这里只记落点。算目标位置、判跨到哪一段、改 transform，
         全部挪到每帧的 tick 里做一次 —— 一帧内来四个 move 也只算一遍。
         跨段时的选中态由 bindSeg 那边同一帧统一改（它按矩形算，不做命中测试），
         这里不再 b.click()，省掉每次跨段的整套样式回写。 */
      act.px = e.clientX;
      act.py = e.clientY;
      start();
    }
    function up() {
      if (!act) return;
      if (act.moved && act.px !== undefined) act.last = idxAt(act.px);
      if (act.moved) {
        suppress = true;
        el.classList.remove('is-dragging');
        /* 松手不等待：当前位置直接起步，320ms 冲到目标段并回弹一下 */
        relFrom = cur;
        relTo = act.last * unit;
        relT0 = performance.now();
        releasing = true;
        var landed = act.last;
        act = null;
        if (raf) cancelAnimationFrame(raf);
        raf = requestAnimationFrame(tick);
        /* v1.0.102：分类/子类/金额/星期这几条筛选滑块没有 bindSeg，
           切换只靠外层 .ct-filters 的 click 委托。拖拽时 suppress 吞掉了 click，
           原来没人改选中态 —— 于是松手回弹到原段、根本切不了。
           这里补一次"提交"：先把选中态按落点改好（和 bindSeg 的 apply 等价），
           再向落点按钮派发一次 click 走原有业务委托。派发的 click 要在下面的
           捕获守卫里放行（用 data-seg-commit 标记），否则又被 suppress 吞掉。 */
        var all = btns();
        if (all.length && landed >= 0 && landed < all.length) {
          var target = all[landed];
          var before = el.style.getPropertyValue('--seg-i');
          all.forEach(function (x, i) { x.classList.toggle('is-active', i === landed); });
          el.style.setProperty('--seg-n', String(all.length));
          el.style.setProperty('--seg-i', String(landed));
          el.dataset.active = String(landed);
          /* 只对真正换了段的情况提交；同一段拖一下不该触发重绘 */
          if (String(landed) !== before) {
            target.dataset.segCommit = '1';
            target.click();
            delete target.dataset.segCommit;
          }
        }
        return;
      }
      /* 只是点了一下没拖动：把内联样式彻底交还 CSS，
         否则会出现"选项已经选了、滑块却还停在原地"的假死。 */
      act = null;
      releaseTransform();
    }
    /* v1.0.65：键盘左右键切换分段，focus 在控件上时可用，reduced-motion 下尤需 */
    el.setAttribute('tabindex', '0');
    el.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      var bs = btns(); if (bs.length < 2) return;
      var i = activeIdx() + (e.key === 'ArrowRight' ? 1 : -1);
      i = (i + bs.length) % bs.length;
      e.preventDefault(); e.stopPropagation();
      bs[i].focus(); bs[i].click();
    });
    el.addEventListener('click', function (e) {
      if (!suppress) return;
      /* v1.0.102：拖拽结束时本函数自己派发的"提交 click"要放行到业务委托，
         只吞浏览器在拖拽后自动补发的那个 click —— 用一次性标记区分。 */
      var b = e.target.closest ? e.target.closest('button') : null;
      if (b && b.dataset.segCommit === '1') {
        suppress = false;
        return;
      }
      suppress = false;
      e.stopPropagation();
      e.preventDefault();
    }, true);
    /* 文档级 pointer 事件只挂一次，所有滑块登记到 SEG_CTRLS 里统一分发；
       天页每次重绘都会重建表单，逐个 addEventListener 会一直堆积。 */
    SEG_CTRLS = SEG_CTRLS.filter(function (c) { return c.el && c.el.isConnected; });
    SEG_CTRLS.push({ el: el, move: onMove, up: up });
    segDocBind();
  }
  function enableSegDragAll() {
    Array.prototype.forEach.call(document.querySelectorAll('.seg'), enableSegDrag);
  }

  function init() {
    hasEcharts = (typeof window.echarts !== 'undefined');
    /* 私人数据门禁：没连到主人仓库就是空账本；连上了先读完私有仓库
       再启动渲染，否则图表会先按空数据画一遍，再整体重画。 */
    /* 远端快照在后台补齐时只重画一次，不让首屏再等一趟网络 */
    if (window.QZPrivate) {
      window.QZPrivate.onRemote = function (remote) {
        if (!remote) return;
        applyDataset(remote);
        if (state.store) mergeSeedWeights();
        renderAll();
      };
    }
    var ready = (window.BILL_READY && typeof window.BILL_READY.then === 'function')
      ? window.BILL_READY : Promise.resolve(window.BILL_DATA || {});
    Promise.resolve(ready).then(function (d) { applyDataset(d); startApp(); },
      function () { applyDataset({}); startApp(); });
  }
  /* v1.11.6：保存类操作的重要提示 —— 离线或没写进仓库时，
     不能再只在同步面板里改一行小字，用户根本看不见。 */
  var saveAlertTimer = 0;
  function showSaveAlert(msg, sub, kind) {
    var el = $('saveAlert');
    if (!el) return;
    var canForce = kind === 'fail';
    el.className = 'save-alert' + (kind ? ' is-' + kind : '') + (canForce ? ' has-act' : '');
    el.innerHTML = '<i class="sa-ico" aria-hidden="true">!</i>' +
      '<span class="sa-main">' + esc(msg) + '</span>' +
      '<span class="sa-sub">' + esc(sub || '') + '</span>' +
      (canForce ? '<button type="button" class="sa-act" id="saveAlertForce" title="用本机数据整份覆盖云端">强制上传</button>' : '') +
      '<button type="button" class="sa-close" id="saveAlertClose" aria-label="关闭提示">×</button>';
    el.hidden = false;
    clearTimeout(saveAlertTimer);
    if (canForce) {
      /* v1.21.4：写入失败 / 冲突的提示带「强制上传」，常驻到成功或手动关闭，不自动消失 */
      var fb = $('saveAlertForce');
      var sync = window.QZSync && window.QZSync.status ? window.QZSync.status() : null;
      if (fb && sync && sync.forcing) { fb.disabled = true; fb.textContent = '正在上传…'; }
      return;
    }
    if (kind !== 'offline') saveAlertTimer = setTimeout(hideSaveAlert, 12000);
  }
  function hideSaveAlert() {
    var el = $('saveAlert');
    if (el) el.hidden = true;
    clearTimeout(saveAlertTimer);
  }
  window.QZSaveAlert = {
    show: showSaveAlert, hide: hideSaveAlert,
    fail: function (msg) { showSaveAlert('数据没存进仓库', msg || '本次改动只在本地，请稍后重试同步。', 'fail'); },
    ok: function () {
      var el = $('saveAlert');
      if (el && !el.hidden && !el.classList.contains('is-offline')) hideSaveAlert();
    }
  };
  function checkSaveEnvironment() {
    if (navigator.onLine === false) {
      showSaveAlert('设备当前未联网', '这次改动只写在本机；联网后会自动补传，别急着清浏览器数据。', 'offline');
      return false;
    }
    var st = window.QZSync && window.QZSync.status ? window.QZSync.status() : null;
    if (!st || !st.cfg || !st.cfg.token) {
      showSaveAlert('还没有连上云端仓库', '这次改动只写在本机。到「云同步」连一次，避免换设备后丢账。', 'offline');
      return false;
    }
    if (st.conflict) {
      showSaveAlert('云端和本地有冲突', '两边都改过，先在「云同步」里选一份保留，否则改动可能不会上传。', 'fail');
      return false;
    }
    hideSaveAlert();
    return true;
  }
  window.addEventListener('offline', function () {
    showSaveAlert('设备已断网', '现在记账只会写在本地，联网后自动补传。', 'offline');
  });
  window.addEventListener('online', function () {
    var el = $('saveAlert');
    if (el && !el.hidden && el.classList.contains('is-offline')) {
      hideSaveAlert();
      toast('已恢复联网，正在补传本地改动', 'info');
    }
  });

  function startApp() {
    document.body.classList.remove('is-booting');
    var pv = window.QZPrivate && window.QZPrivate.status && window.QZPrivate.status();
    if (pv && pv.error) toast('私人数据未载入：' + pv.error + '（当前显示空账本）', 'warn');
    state.store = loadStore();
    mergeSeedWeights();
    /* v1.12.0: 首帧脚本已按 auto/light/dark 写入 data-theme，这里只同步 state。 */
    state.theme = effectiveTheme();
    document.documentElement.setAttribute('data-theme', state.theme);
    if (window.matchMedia) {
      var mq = matchMedia('(prefers-color-scheme: dark)');
      var onSys = function () { if (themePref() === 'auto') switchTheme(sysDark() ? 'dark' : 'light', true, 'center'); };
      if (mq.addEventListener) mq.addEventListener('change', onSys);
      else if (mq.addListener) mq.addListener(onSys);
    }

    loadCatColors();
    state.anchorDate = todayStr();
    var now0 = new Date();
    state.notesCal = { year: now0.getFullYear(), month: now0.getMonth() + 1 };
    state.notesDay = todayStr();
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', state.theme === 'dark' ? '#0d121c' : '#f5f7fa');

    buildSelectOptions();
    /* 更新条上那枚版本号小签：跟着 ASSET_V 走，不用每次发版手改 HTML */
    var ubv = $('ubVer');
    if (ubv) ubv.textContent = 'v' + ASSET_V;
    bindEvents();
    bindFilterCollapse();
    bindCubeFrame();
    bindDatePicker();
    bindHoverTip();
    state.layout = readLayout();
    initOverviewLayout();
    initPay();
    syncFilterUI();
    setScaleActive(state.scale);
    renderAll();
    enableSegDragAll();

    /* 默认打开账单；地址栏带深链（含旧的 #/analysis）则优先深链 */
    var initialRoute = parseRoute() || 'calendar';
    bindRoute();
    /* v1.0.98：每次打开都落到「今天」的天页面，不再看地址栏有没有 hash。
       原先带 #/calendar 刷新会跳过这句，落回 state.scale 的初始值（月历），
       同一个网址首次打开与刷新两种结果；现在初始值已是 day，这里再兜一次底。
       应用内切视图走 hashchange -> setView，不会经过这里，粒度不会被重置。 */
    if (initialRoute === 'calendar') gotoToday();
    setView(initialRoute);

    /* v1.8.5：备份提醒放在首屏之后 —— 打开就要看得见图，
       提示晚 3 秒再出来，不和启动动画抢注意力。 */
    setTimeout(maybeBackupTip, 3000);
    setTimeout(checkAutoSnapshot, 4200);

    /* 门禁没过：整块内容换成「未解锁」，不给看也不给记 */
    if (LOCKED) showLockGate(false);

    if (!hasEcharts) toast('ECharts 未加载，图表不可用', 'warn');
    /* 魔方页在后台先热起来：点导航时不再等 iframe 加载 + 图表首绘。
       v1.12.5：原来是死等 700ms 才动手；改成「一有空就挂，最晚 700ms」——
       浏览器空闲时提前把 627KB 文档拉进缓存，忙的时候行为跟以前一致。 */
    /* v1.12.9：多开页面（两个标签、或网页 + 已装到主屏的 PWA）以前各存各的内存副本：
       A 记的一笔写进密屉，B 还抱着旧的那份，B 再记一笔就把 A 的整份覆盖掉。
       这里盯住密屉：别的页面写过了就解密、灌回来、重绘。 */
    window.addEventListener('storage', function (e) {
      if (!e || (e.key !== 'qingzhang.vault.ledger.v1' && e.key !== 'qingzhang.vault.ledger.v1.ping')) return;
      if (!window.QZ_VAULT_KEY || !window.QZVault || !window.QZ) return;
      if (window.__qzTabSync) return;
      window.__qzTabSync = true;
      window.QZVault.load(window.QZ_VAULT_KEY, 'ledger').then(function (s) {
        window.__qzTabSync = false;
        if (!s || !Array.isArray(s.added)) return;
        try { window.QZ.setStore(s); } catch (err) { return; }
        toast('另一个页面改过账本，已同步过来', 'info', { low: true });
      }, function () { window.__qzTabSync = false; });
    });

    if (window.requestIdleCallback) requestIdleCallback(mountCube, { timeout: 700 });
    else setTimeout(mountCube, 700);
    requestAnimationFrame(function () {
      setTimeout(function () {
        var veil = $('bootVeil');
        if (veil) veil.classList.add('is-done');
      }, 420);
    });
  }

  /* ---------------- 对外挂钩（assets/sync.js 用） ----------------
     同步层不碰内部结构，只通过这几个方法读一份快照、灌一份快照。 */
  window.QZ = {
    getStore: function () {
      return {
        added: state.store.added,
        edited: state.store.edited,
        deleted: state.store.deleted,
        weights: state.store.weights || {},
        weightCleared: state.store.weightCleared || [],
        notes: state.store.notes || [],
        pay: state.store.pay || null,
        theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
        layout: state.layout || null
      };
    },
    setStore: function (s) {
      s = s || {};
      var before = JSON.stringify(state.store);
      var next = {
        added: Array.isArray(s.added) ? s.added : [],
        edited: (s.edited && typeof s.edited === 'object' && !Array.isArray(s.edited)) ? s.edited : {},
        deleted: Array.isArray(s.deleted) ? s.deleted : [],
        weights: cleanWeights(s.weights),
        weightCleared: cleanWeightCleared(s.weightCleared),
        notes: cleanNotes(s.notes),
        pay: cleanPay(s.pay)
      };
      state.store = next;
      mergeSeedWeights();
      var changed = JSON.stringify(next) !== before;
      /* 社保 / 报销也跟着 store 走了：远端那份和本地不一样就重画两张卡。
         值相同就不动 DOM —— 每分钟轮询不会把正在编辑的输入框重建掉。 */
      var inPay = next.pay ? JSON.stringify(payOrDefaults(next.pay)) : '';
      if (inPay && pay && inPay !== JSON.stringify(pay)) {
        pay = payOrDefaults(next.pay);
        renderPay();
        paintReimbDate();
      }
      if (validLayout(s.layout)) {
        /* v1.26.0：布局按保存时间取新；云端旧排布不能把本地刚调好的Layout冲掉。
           本地更新时反推一次，保证另一台设备也能拿到这份新排布。 */
        var curL = readLayout(), inL = s.layout, keepL = curL;
        var inAt = String(inL.savedAt || ''), curAt = String(curL && curL.savedAt || '');
        if (!curL) keepL = inL;
        else if (inAt && curAt) keepL = inAt > curAt ? inL : curL;
        else if (inAt || !curAt) keepL = inL;
        state.layout = keepL;
        writeLayout(keepL);
        applyLayout(keepL);
        if (keepL === curL && keepL !== inL && typeof setTimeout === 'function') {
          setTimeout(function () { if (window.QZSync && QZSync.flush) QZSync.flush(); }, 0);
        }
      }
      /* 云端内容没变就什么也不做：每分钟轮询不再重建天页、不再重播入场动画 */
      if (changed) { saveStore(); renderAll(); }
    },
    theme: function () {
      return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    },
    setTheme: function (t) { if (t === 'dark' || t === 'light') setTheme(t); },
    setThemePref: function (p) { setThemePref(p); },
    onStoreChange: function (fn) { if (typeof fn === 'function') STORE_HOOKS.push(fn); },
    pickOpen: function () { return !!gp.open; },
    toast: toast
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
