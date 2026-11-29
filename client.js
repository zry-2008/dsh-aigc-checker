window.__ModuleLoader__.load({
  id: 'dsh-aigc-checker',

  factory(require) {
    const React = require('react')
    const { useState, useMemo } = React
    const h = React.createElement

    const PANEL_ID = 'aigc-checker'
    const TITLE = 'AI 文风检测'

    /* ----------------------------------------------------------------- *
     *  词表
     * ----------------------------------------------------------------- */

    const TIER1 = ['值得注意的是', '值得一提的是', '综上所述', '总而言之', '由此可见', '毋庸置疑', '不容置疑', '一言以蔽之', '归根结底', '简而言之', '放眼当下', '众所周知', '不言而喻', '毫无疑问', '需要强调的是', '必须指出的是']
    const TIER2 = ['不可否认', '诚然', '换言之', '换句话说', '从某种意义上说', '在一定程度上', '发挥着重要作用', '具有重要意义', '起到了关键作用', '起到了重要作用', '不难发现', '需要指出的是', '我们可以看出', '具有重要的现实意义', '从某种程度上看', '大致可以说', '应该说', '有目共睹', '相形之下']
    const TIER3 = ['首先', '其次', '再次', '最后', '一方面', '另一方面', '不仅', '随着', '在当今社会', '总的来说', '与此同时', '日益', '此外', '鉴于此', '总体而言', '整体来看', '综合来看', '具体而言', '简言之']
    const TICS = ['这就是', '这才是', '也正是', '恰恰是', '正因如此']

    /* AI 固定句式：正则直接匹配腔调，词表抓不到的组合由这一层兜住 */
    const PATTERN_RULES = [
      { re: /不仅[^。！？；]{2,30}(而且|还|也)/, label: '不仅…而且' },
      { re: /正是[^。！？；]{2,20}才/, label: '正是…才' },
      { re: /从[^。！？；]{2,12}(角度|层面|维度)(来看|看|而言)/, label: '从…角度看' },
      { re: /在[^。！？；]{2,16}(背景|语境|前提)下/, label: '在…背景下' },
      { re: /随着[^。！？；]{2,16}(的|不断|日益|深入)/, label: '随着…' },
      { re: /(一方面|既要)[^。！？；]{2,40}(另一方面|又要)/, label: '一方面…另一方面' },
      { re: /所谓[^。！？；]{1,12}是指/, label: '所谓…是指' },
      { re: /[^。！？；]{2,20}(的发展|的进程|的趋势)(表明|显示|说明)/, label: '…的发展表明' },
      { re: /(应当|应该|需要)(看到|认识到|重视)/, label: '应当认识到' }
    ]

    /* 具体锚点：数字、书名号、引文、括号补注、英文术语。人写东西会落到底处，AI 常常泛泛而谈 */
    const CONCRETE_RE = /[0-9]+(?:\.[0-9]+)?%?|《[^》]{1,40}》|「[^」]{1,40}」|“[^”]{1,60}”|\([^)]{2,40}\)|（[^）]{2,40}）|[A-Za-z]{3,}(?:\s+[A-Za-z]{3,}){0,3}/g

    /* 句首连接词：AI 习惯用"首先/此外/综上"给读者报路，人写东西更常直接切入 */
    const HEAD_WORDS = ['首先', '其次', '再次', '此外', '然而', '因此', '所以', '但是', '随着', '综上', '总的来说', '与此同时', '一方面', '另一方面', '不仅', '值得', '需要']

    /* ----------------------------------------------------------------- *
     *  学习记录（只在本机 localStorage）
     * ----------------------------------------------------------------- */

    const STORE_KEY = 'aigc-checker.v2'
    const MAX_FEEDBACK = 40
    const DEFAULT_CUT = 45

    const EMPTY_STORE = { feedback: [], banned: [], added: [], cut: null, acc: null }

    function loadStore() {
      try {
        const raw = localStorage.getItem(STORE_KEY)
        if (!raw) return EMPTY_STORE
        const o = JSON.parse(raw)
        if (!o || typeof o !== 'object') return EMPTY_STORE
        return {
          feedback: Array.isArray(o.feedback) ? o.feedback.filter(function (x) {
            return x && typeof x.score === 'number' && (x.label === 'ai' || x.label === 'human')
          }) : [],
          banned: Array.isArray(o.banned) ? o.banned.filter(function (x) { return typeof x === 'string' }) : [],
          added: Array.isArray(o.added) ? o.added.filter(function (x) { return typeof x === 'string' }) : [],
          cut: typeof o.cut === 'number' ? o.cut : null,
          acc: typeof o.acc === 'number' ? o.acc : null
        }
      } catch (e) {
        return EMPTY_STORE
      }
    }

    function saveStore(s) {
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(s))
      } catch (e) {
        /* 隐私模式或存储被禁用：本会话仍可用，只是不持久 */
      }
    }

    /* 一维切点搜索：在已标记样本上找让「AI/人类」分得最准的那条线 */
    function learnCut(feedback) {
      if (feedback.length < 4) return null
      const aiCount = feedback.filter(function (s) { return s.label === 'ai' }).length
      const humanCount = feedback.length - aiCount
      if (!aiCount || !humanCount) return null
      let bestCut = DEFAULT_CUT
      let bestAcc = -1
      for (let t = 12; t <= 94; t += 1) {
        let ok = 0
        for (const s of feedback) {
          const pred = s.score >= t ? 'ai' : 'human'
          if (pred === s.label) ok += 1
        }
        const acc = ok / feedback.length
        if (acc > bestAcc + 1e-9) {
          bestAcc = acc
          bestCut = t
        }
      }
      return { cut: bestCut, acc: bestAcc, n: feedback.length }
    }

    /* ----------------------------------------------------------------- *
     *  统计
     * ----------------------------------------------------------------- */

    function clamp(x) {
      return Math.max(0, Math.min(1, x))
    }

    function mean(list) {
      if (!list.length) return 0
      let s = 0
      for (const v of list) s += v
      return s / list.length
    }

    function cv(list) {
      const m = mean(list)
      if (!m) return 0
      let acc = 0
      for (const v of list) acc += (v - m) * (v - m)
      return Math.sqrt(acc / list.length) / m
    }

    function countOf(text, token) {
      let c = 0
      let from = 0
      for (;;) {
        const at = text.indexOf(token, from)
        if (at < 0) break
        c += 1
        from = at + token.length
      }
      return c
    }

    // 语义层用的二元字组：去标点，跳过纯虚字组合，近似"词"
    const STOP_SET = new Set('的了是在和有这那我你他她它不都也很还要会可以与及或但而且因为所以如果就是没有一二三四五六七八九十个上下里外中的地得着过把被让给对从向于为以之其此该各每'.split(''))
    const COLLOQ_RE = /我(?!们)|吧|呢|啊|嘛|挺|特|其实|反正|干脆|居然|竟然|说白了|怎么说呢|整|贼|蛮|超级|特别/g

    function bigrams(s) {
      let clean = ''
      for (const ch of s) {
        if (/[\u4e00-\u9fa5A-Za-z0-9]/.test(ch)) clean += ch
      }
      const set = new Set()
      for (let i = 0; i + 1 < clean.length; i += 1) {
        const a = clean[i]
        const b = clean[i + 1]
        if (STOP_SET.has(a) || STOP_SET.has(b)) continue
        set.add(a + b)
      }
      return set
    }

    function jaccard(a, b) {
      if (!a.size || !b.size) return 0
      let inter = 0
      a.forEach(function (x) { if (b.has(x)) inter += 1 })
      return inter / (a.size + b.size - inter)
    }

    function detectParallelism(sentences) {
      let hits = 0
      let i = 0
      while (i < sentences.length - 2) {
        const head = sentences[i].slice(0, 2)
        const same = head.length === 2 &&
          sentences[i + 1].slice(0, 2) === head &&
          sentences[i + 2].slice(0, 2) === head
        if (!same) { i += 1; continue }
        let j = i
        while (j < sentences.length && sentences[j].slice(0, 2) === head) j += 1
        hits += j - i
        i = j
      }
      return hits
    }

    // ---- 文体识别：不同文体给不同的权重口径与分界 ----
    const GENRE_TERMS = ['研究', '实验', '数据', '模型', '方法', '结论', '分析', '理论', '样本', '变量', '机制', '结果表明', '论文', '文献', '假设', '观测', '统计']
    const GENRE_OFFICIAL = ['指出', '强调', '要求', '部署', '落实', '推进', '加强', '完善', '规范', '贯彻', '保障', '监管', '统筹', '扎实', '有效', '切实']
    const GENRE_PRONOUNS = ['我', '你', '他', '她', '它', '我们', '你们', '他们', '咱们']

    const GENRE_ADJUST = {
      academic: { mult: [0.45, 1, 1.1, 1, 1, 0.75, 0.6, 1, 1, 0.9], cutDelta: 3, label: '学术文体' },
      argument: { mult: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1], cutDelta: 0, label: '议论文体' },
      narrative: { mult: [0.6, 1, 1, 1, 1, 1.3, 1, 1, 1, 0.8], cutDelta: 0, label: '叙事文体' },
      colloquial: { mult: [0.6, 1.2, 1, 1, 1, 1, 0.7, 1, 1, 0.45], cutDelta: -3, label: '口语文本' },
      official: { mult: [1, 1.1, 1.4, 1.1, 1, 1, 1, 1, 1, 1], cutDelta: 2, label: '公文文体' }
    }

    function detectGenre(f) {
      // f: { termCount, officialCount, colloqRate, avgSent, sentences, pronCount, quoteCount, hitCount, headRatio, parallel, per100 }
      // 决策树：特征密度达到明确门槛才切换口径，其余一律兜底议论文体
      const termDensity = f.termCount * f.per100
      const offDensity = f.officialCount * f.per100
      const quoteDensity = f.quoteCount * f.per100
      const pronDensity = f.pronCount * f.per100
      if (termDensity >= 3) return { genre: 'academic', scores: { academic: 1 } }
      if (offDensity >= 0.8) return { genre: 'official', scores: { official: 1 } }
      if (quoteDensity >= 0.5 && pronDensity >= 1.5) return { genre: 'narrative', scores: { narrative: 1 } }
      if (f.colloqRate >= 0.6) return { genre: 'colloquial', scores: { colloquial: 1 } }
      return { genre: 'argument', scores: { argument: 1 } }
    }

    function activeLexicon(store) {
      const banned = store && store.banned ? store.banned : []
      const added = store && store.added ? store.added : []
      const keep = function (w) { return banned.indexOf(w) < 0 }
      return [
        { words: TIER1.filter(keep), weight: 3, tier: 1 },
        { words: TIER2.filter(keep).concat(added), weight: 2, tier: 2 },
        { words: TIER3.filter(keep), weight: 1, tier: 3 }
      ]
    }

    function analyze(raw, store) {
      const s = store || EMPTY_STORE
      const text = String(raw == null ? '' : raw)
      const stripped = text.replace(/\s+/g, '')
      const chars = stripped.length

      const paragraphs = text.split(/\n+/).map(function (p) { return p.trim() }).filter(Boolean)
      const paraLens = paragraphs.map(function (p) { return p.replace(/\s+/g, '').length })

      const sentences = stripped.split(/(?<=[。！？；])/).map(function (x) { return x.trim() }).filter(Boolean)
      const n = sentences.length
      const sentLens = sentences.map(function (x) { return x.length })

      const dash = countOf(text, '——') + countOf(text, '—')
      const semi = countOf(text, '；')

      const lexicon = activeLexicon(s)
      let hitScore = 0
      const hits = []
      for (const group of lexicon) {
        for (const word of group.words) {
          const c = countOf(text, word)
          if (c > 0) {
            hitScore += c * group.weight
            hits.push({ word: word, count: c, tier: group.tier, weight: c * group.weight })
          }
        }
      }
      hits.sort(function (a, b) { return b.weight - a.weight })

      const tics = []
      for (const word of TICS) {
        const c = countOf(text, word)
        if (c > 0) tics.push({ word: word, count: c })
      }

      const avgSent = mean(sentLens)
      const cvLen = cv(sentLens)
      const cvPara = cv(paraLens)
      const parallel = detectParallelism(sentences)
      const per100 = chars ? 100 / chars : 0
      const paraApplicable = paragraphs.length >= 2

      let patternHits = 0
      const patterns = []
      for (const rule of PATTERN_RULES) {
        const m = text.match(new RegExp(rule.re.source, 'g'))
        const c = m ? m.length : 0
        if (c > 0) { patternHits += c; patterns.push({ label: rule.label, count: c }) }
      }

      const concrete = (text.match(CONCRETE_RE) || []).length
      const headHits = sentences.filter(function (line) {
        return HEAD_WORDS.some(function (w) { return line.indexOf(w) === 0 })
      }).length
      const headRatio = n ? headHits / n : 0

      // 语义层：句间重复、信息密度均匀度、口语度
      const bg = sentences.map(bigrams)
      let repSum = 0
      for (let i = 1; i < bg.length; i += 1) repSum += jaccard(bg[i - 1], bg[i])
      const sentRep = bg.length > 1 ? repSum / (bg.length - 1) : 0
      const dens = bg.map(function (set, i) { return set.size / Math.max(1, sentences[i].length) })
      const densCv = cv(dens)
      const colloqRate = (text.match(COLLOQ_RE) || []).length * per100

      // 文体特征：术语、公文词、人称代词、引号
      const termCount = GENRE_TERMS.reduce(function (s, w) { return s + countOf(text, w) }, 0)
      const officialCount = GENRE_OFFICIAL.reduce(function (s, w) { return s + countOf(text, w) }, 0)
      const pronCount = GENRE_PRONOUNS.reduce(function (s, w) { return s + countOf(text, w) }, 0)
      const quoteCount = countOf(text, '“') + countOf(text, '”') + countOf(text, '「') + countOf(text, '」') + countOf(text, '"')
      const hitCount = hits.reduce(function (s, x) { return s + x.count }, 0)

      const genreInfo = detectGenre({
        termCount: termCount, officialCount: officialCount, colloqRate: colloqRate,
        avgSent: avgSent, sentences: n, pronCount: pronCount, quoteCount: quoteCount,
        hitCount: hitCount, headRatio: headRatio, parallel: parallel, per100: per100
      })
      const genreAdj = GENRE_ADJUST[genreInfo.genre] || GENRE_ADJUST.argument

      const sentApplicable = n >= 4
      const sub = [
        { key: '句长规整度', value: n >= 4 ? clamp((0.85 - cvLen) / 0.45) * clamp(avgSent / 25) : clamp((avgSent - 20) / 30), active: true },
        { key: '套话密度', value: clamp(hitScore / Math.max(1, n / 10)), active: true },
        { key: '句式套路', value: clamp((patternHits * per100) / 0.8), active: true },
        { key: '句首趋同', value: clamp(headRatio / 0.5), active: true },
        { key: '具体锚点', value: clamp(1 - (concrete * per100) / 2.0), active: true },
        { key: '标点习惯', value: clamp((dash * per100) / 3 + (semi * per100) / 8), active: true },
        { key: '段落均匀度', value: clamp(1 - cvPara / 0.8), active: paraApplicable },
        { key: '句间重复', value: clamp(sentRep / 0.22), active: n >= 3 },
        { key: '信息均匀', value: clamp(1 - densCv / 0.55), active: n >= 3 },
        { key: '口语度', value: clamp(1 - colloqRate / 1.2), active: true }
      ]

      const WEIGHTS = [0.21, 0.18, 0.13, 0.10, 0.05, 0.04, 0.05, 0.06, 0.05, 0.13]
      const mult = genreAdj.mult
      let num = 0
      let den = 0
      for (let i = 0; i < sub.length; i += 1) {
        if (!sub[i].active) continue
        num += WEIGHTS[i] * sub[i].value * mult[i]
        den += WEIGHTS[i] * mult[i]
      }
      const score = den ? (100 * num) / den : 0

      const sentenceRows = sentences.map(function (line, i) {
        const inLine = []
        for (const group of lexicon) {
          for (const word of group.words) {
            if (line.indexOf(word) >= 0 && inLine.indexOf(word) < 0) inLine.push(word)
          }
        }
        const pats = []
        for (const rule of PATTERN_RULES) {
          if (new RegExp(rule.re.source).test(line)) pats.push(rule.label)
        }
        let sc = 0
        if (line.length > 45) sc += 0.22
        else if (line.length > 30) sc += 0.10
        for (const group of lexicon) {
          let hitGroup = false
          for (const word of group.words) {
            if (line.indexOf(word) >= 0) { hitGroup = true; break }
          }
          if (hitGroup) sc += group.tier === 1 ? 0.36 : group.tier === 2 ? 0.22 : 0.12
        }
        for (const p of pats) sc += 0.28
        for (const w of TICS) { if (line.indexOf(w) >= 0) { sc += 0.18; break } }
        if (HEAD_WORDS.some(function (w) { return line.indexOf(w) === 0 })) sc += 0.10
        return {
          index: i + 1,
          length: line.length,
          head: line.slice(0, 2),
          hits: inLine,
          patterns: pats,
          tic: TICS.filter(function (w) { return line.indexOf(w) >= 0 }),
          long: line.length > 50,
          aiScore: Math.min(1, sc),
          text: line
        }
      })

      return {
        chars: chars,
        paragraphs: paragraphs.length,
        paraApplicable: paraApplicable,
        sentenceRows: sentenceRows,
        sentences: n,
        avgSent: avgSent,
        cvLen: cvLen,
        cvPara: cvPara,
        dash: dash,
        semi: semi,
        parallel: parallel,
        hits: hits,
        tics: tics,
        patterns: patterns,
        patternHits: patternHits,
        concrete: concrete,
        headHits: headHits,
        headRatio: headRatio,
        sentRep: sentRep,
        densCv: densCv,
        colloqRate: colloqRate,
        termCount: termCount,
        officialCount: officialCount,
        pronCount: pronCount,
        quoteCount: quoteCount,
        hitCount: hitCount,
        genre: genreInfo.genre,
        genreLabel: genreAdj.label,
        genreScores: genreInfo.scores,
        genreDelta: genreAdj.cutDelta,
        sub: sub,
        score: score
      }
    }

    /* ----------------------------------------------------------------- *
     *  判定（分界可被学习挪动）
     * ----------------------------------------------------------------- */

    function cutOf(store) {
      return store && typeof store.cut === 'number' ? store.cut : DEFAULT_CUT
    }

    function verdictOf(score, cut) {
      const isAi = score >= cut
      if (score >= cut + 20) return { label: '高度疑似 AI 直出', color: 'var(--dsw-alias-state-error-primary)', isAi: true }
      if (isAi) return { label: '偏 AI，但有人工加工痕迹', color: 'var(--dsw-alias-state-warn-primary)', isAi: true }
      if (score >= cut - 17) return { label: 'AI 腔偏弱，特征混杂', color: 'var(--dsw-alias-brand-primary)', isAi: false }
      return { label: '未检出 AI 腔特征', color: 'var(--dsw-alias-state-success-primary)', isAi: false }
    }

    function fusionOf(score, cut, model) {
      if (!model || model.status !== 'ok') return null
      const heur = score >= cut
      const m = model.ai >= 50
      if (heur && m) return { label: '双引擎一致：高度疑似', color: 'var(--dsw-alias-state-error-primary)' }
      if (heur && !m) return { label: '统计疑似 · 模型未见', color: 'var(--dsw-alias-state-warn-primary)' }
      if (!heur && m) return { label: '模型疑似 · 统计未见', color: 'var(--dsw-alias-state-warn-primary)' }
      return { label: '双引擎一致：未检出', color: 'var(--dsw-alias-state-success-primary)' }
    }

    function barColor(v) {
      if (v >= 0.75) return 'var(--dsw-alias-state-error-primary)'
      if (v >= 0.45) return 'var(--dsw-alias-state-warn-primary)'
      return 'var(--dsw-alias-brand-primary)'
    }

    function subOf(r, key) {
      for (const item of r.sub) if (item.key === key) return item
      return { key: key, value: 0, active: true }
    }

    function diagnose(r) {
      const notes = []
      const advice = []

      if (r.sentences >= 4 && subOf(r, '句长规整度').value >= 0.7) {
        notes.push('句子长度太整齐：平均 ' + r.avgSent.toFixed(1) + ' 字一句，变异系数 ' + r.cvLen.toFixed(2) +
          '。人写长文会突然插进七个字的短句，AI 不会。')
        advice.push('拆长句、插短句：把几个 40 字以上的长句砍成两句，再在段中间放一句五六个字的判断句。')
      }

      if (r.hits.length) {
        const total = r.hits.reduce(function (s, x) { return s + x.count }, 0)
        notes.push('命中套话 ' + total + ' 处。下面每个词都可以点掉——判错了就把它从你的词表里划掉。')
        advice.push('把这些连接词换成不用词的转场：直接说事，靠意思衔接，不靠"首先""综上所述"报路。')
      }

      if (r.patterns && r.patterns.length) {
        notes.push('命中 ' + r.patternHits + ' 处固定句式：' +
          r.patterns.map(function (p) { return p.label + '×' + p.count }).join('、') +
          '。这比单个词更难藏——它是句子的装配方式。')
        advice.push('把复句拆开：留下"不仅"那半句，另外半句另起一句写，不要用"而且/还"接。')
      }

      if (r.sentences >= 4 && r.headRatio >= 0.4) {
        notes.push('有 ' + r.headHits + '/' + r.sentences + ' 句拿连接词开头，像在给读者报路。')
        advice.push('至少一半的段落首句直接说事，不要用"首先""此外""综上"起头。')
      }

      if (r.chars >= 120 && subOf(r, '具体锚点').value >= 0.7) {
        notes.push('通篇只有 ' + r.concrete + ' 处具体锚点（数字、引文、括号补注、英文术语）。' +
          '没落到具体处，是 AI 文本最稳定的特征之一。')
        advice.push('每两三百字至少落一个具体东西：年份、数据、人名、书名、实验条件。')
      }

      if (r.dash > 0 && subOf(r, '标点习惯').value >= 0.35) {
        notes.push('破折号 ' + r.dash + ' 个、分号 ' + r.semi + ' 个。AI 特别爱用破折号做插入补充。')
        advice.push('破折号删到两三个以内，插入语改用逗号或干脆独立成句。')
      }

      if (r.paragraphs >= 2 && subOf(r, '段落均匀度').value >= 0.6) {
        notes.push('段落长度变异系数 ' + r.cvPara.toFixed(2) + '，' + r.paragraphs + ' 段几乎一样长。')
        advice.push('把段落长度打散：重点段可以很短，铺垫段可以长，别让每段都落在同一档字数。')
      }

      if (r.parallel > 0) {
        notes.push('检出 ' + r.parallel + ' 句连续同开头，排比太整齐。')
        advice.push('连续三句同一开头，拆掉其中一句的句式。')
      }

      if (r.tics.length) {
        notes.push('AI 腔收束句：' + r.tics.map(function (x) { return x.word + '×' + x.count }).join('、') +
          '。这类"这就是……""这才是……"是模型写议论文的固定尾音。')
      }

      if (!notes.length) {
        notes.push('各项特征比较混合，没有单项特别突出。')
      }

      return { notes: notes, advice: advice }
    }

    /* ----------------------------------------------------------------- *
     *  详细报告
     * ----------------------------------------------------------------- */

    function escapeRe(s) {
      return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }

    /* 把原文切成 [{text, mark}]，mark 为 true 的是命中词或破折号 */
    function highlightParts(text, words) {
      const uniq = []
      for (const w of words) {
        if (w && uniq.indexOf(w) < 0) uniq.push(w)
      }
      if (!uniq.length) return [{ text: text, mark: false }]
      uniq.sort(function (a, b) { return b.length - a.length })
      const pattern = uniq.map(escapeRe).join('|')
      const re = new RegExp('(' + pattern + ')', 'g')
      return text.split(re)
        .filter(function (p) { return p !== '' })
        .map(function (p) { return { text: p, mark: uniq.indexOf(p) >= 0 } })
    }

    function subRawText(out, key) {
      const per100 = out.chars ? 100 / out.chars : 0
      if (key === '句长规整度') {
        if (out.sentences < 4) return '只有 ' + out.sentences + ' 句，只按平均句长粗估（' + out.avgSent.toFixed(1) + ' 字/句）'
        return '平均 ' + out.avgSent.toFixed(1) + ' 字/句，变异系数 ' + out.cvLen.toFixed(3)
      }
      if (key === '套话密度') {
        const total = out.hits.reduce(function (s, x) { return s + x.weight }, 0)
        return '命中 ' + out.hits.length + ' 种、加权 ' + total.toFixed(0) + ' 分（每 10 句归一）'
      }
      if (key === '句式套路') {
        if (!out.patterns || !out.patterns.length) return '未检出固定句式'
        return '命中 ' + out.patternHits + ' 处：' +
          out.patterns.map(function (p) { return p.label + '×' + p.count }).join('、')
      }
      if (key === '句首趋同') {
        return out.headHits + '/' + out.sentences + ' 句以连接词开头（' + Math.round(out.headRatio * 100) + '%）'
      }
      if (key === '具体锚点') {
        return '具体锚点 ' + out.concrete + ' 处（每百字 ' + (out.concrete * per100).toFixed(2) + '），越多越像人写'
      }
      if (key === '标点习惯') {
        return '破折号 ' + out.dash + '（每百字 ' + (out.dash * per100).toFixed(2) + '）、分号 ' + out.semi + '（每百字 ' + (out.semi * per100).toFixed(2) + '）'
      }
      if (key === '段落均匀度') {
        if (!out.paraApplicable) return '只有 1 段，不参与计分'
        return out.paragraphs + ' 段，长度变异系数 ' + out.cvPara.toFixed(3)
      }
      if (key === '句间重复') {
        if (out.sentences < 3) return '句子太少，不参与计分'
        return '相邻句二元组平均重叠 ' + (out.sentRep * 100).toFixed(0) + '%（越高越像在复述同一个意思）'
      }
      if (key === '信息均匀') {
        if (out.sentences < 3) return '句子太少，不参与计分'
        return '每句信息密度变异系数 ' + out.densCv.toFixed(3) + '（越均匀越像 AI 铺陈）'
      }
      if (key === '口语度') {
        return '口语标记 ' + Math.round((out.colloqRate * out.chars) / 100) + ' 处（每百字 ' + out.colloqRate.toFixed(2) + '），越多越像人说话'
      }
      return '—'
    }

    function breakPoint(text) {
      const marks = ['，', '而且', '并且', '同时', '因而', '因此', '所以', '但是', '但', '而']
      for (const m of marks) {
        const i = text.indexOf(m)
        if (i > 6 && i < text.length - 8) return { mark: m, idx: i }
      }
      return null
    }

    function shortQuote(text, n) {
      const lim = n || 22
      return text.length > lim ? text.slice(0, lim) + '…' : text
    }

    /* 具体到句的修改建议：每条给对象、动作、做法、影响的指标 */
    function buildGuidance(out) {
      const tips = []

      const longRows = out.sentenceRows
        .filter(function (r) { return r.length > 30 })
        .sort(function (a, b) { return b.length - a.length })
        .slice(0, 3)

      for (const r of longRows) {
        const bp = breakPoint(r.text)
        const at = bp
          ? (bp.mark === '，'
            ? '在第 ' + (r.text.slice(0, bp.idx).split('，').length) + ' 个逗号处断开'
            : '在「' + bp.mark + '」前断开')
          : '换个断法'
        const around = bp
          ? (bp.idx > 6 ? '…' : '') + r.text.slice(Math.max(0, bp.idx - 6), bp.idx + 18) + (bp.idx + 18 < r.text.length ? '…' : '')
          : shortQuote(r.text)
        tips.push({
          level: r.length >= 45 ? 'high' : 'mid',
          tag: '断句',
          target: '第 ' + r.index + ' 句 · ' + r.length + ' 字',
          where: around,
          action: at,
          how: bp
            ? (bp.mark === '，'
              ? '在这个逗号处断成两句。后一句补上主语再收尾，不要让它继续挂着前面的修饰。'
              : '在「' + bp.mark + '」前断成两句，把并列成分拆开说。')
            : '句中找不到停顿点，说明定语或并列堆得太长。删掉一个并列成分，或把修饰语单拎出来说一句。',
          impact: '句长规整度'
        })
      }

      for (const h of out.hits.slice(0, 4)) {
        tips.push({
          level: h.tier === 1 ? 'high' : h.tier === 2 ? 'mid' : 'low',
          tag: '套话',
          target: h.word + ' ×' + h.count,
          where: '',
          action: h.tier === 1 ? '删掉这个提示词' : '换成实义表达',
          how: h.tier === 1
            ? '「' + h.word + '」是纯提示词，删掉它连同紧跟的逗号，句子照样通顺。'
            : '「' + h.word + '」把话讲得太满。要么直接下结论，要么补上具体对象：谁、在哪、什么量级。',
          impact: '套话密度'
        })
      }

      const patternRows = out.sentenceRows.filter(function (r) { return r.patterns && r.patterns.length })
      for (const r of patternRows.slice(0, 2)) {
        const label = r.patterns[0]
        const howMap = {
          '不仅…而且': '只留「不仅」那半句，「而且/还」后面的话另起一句，用具体的事接上。',
          '正是…才': '把条件句拆开：先说结果，再补一句说条件，不要用「正是…才」一口气套住。',
          '从…角度看': '删掉「从……角度来看」这个框架，直接给判断，出处挪到句尾或脚注。',
          '在…背景下': '背景压成半句，或挪到上一句末尾，不要用「在……背景下」起句。',
          '随着…': '把「随着」从句首挪走，改成时间点开头：二〇一九年之后，……',
          '一方面…另一方面': '两半拆成两句，第二句不要用「另一方面」开头。',
          '所谓…是指': '直接写「X 指的是 Y」，不要用「所谓……是指」。',
          '…的发展表明': '把「……的发展表明」压成一个短主语，或直接引数据。',
          '应当认识到': '删掉「应当认识到」，直接写要认识到的内容。'
        }
        tips.push({
          level: 'mid',
          tag: '句式',
          target: '第 ' + r.index + ' 句 · ' + label,
          where: shortQuote(r.text, 30),
          action: '拆掉「' + label + '」',
          how: howMap[label] || '把这个句式拆成两句陈述句，先给事实，再给判断。',
          impact: '句式套路'
        })
      }

      if (out.chars >= 120 && subOf(out, '具体锚点').value >= 0.7) {
        tips.push({
          level: 'mid',
          tag: '具体性',
          target: '全文 · 锚点 ' + out.concrete + ' 处',
          where: '',
          action: '落一个具体的东西',
          how: '每两三百字至少给一处：年份、数据、人名、书名、实验条件、地名。空泛是 AI 最稳定的特征，具体是人的签名。',
          impact: '具体锚点'
        })
      }

      if (out.dash > 2) {
        tips.push({
          level: out.dash >= 6 ? 'high' : 'mid',
          tag: '标点',
          target: '破折号 ' + out.dash + ' 个',
          where: '',
          action: '逐个换成逗号或句号',
          how: '中文一篇文章两三个破折号就够。一个是补充说明就换逗号，一个是转折就换句号——别用标点代替逻辑。',
          impact: '标点习惯'
        })
      }

      if (!out.paraApplicable && out.sentences > 4) {
        tips.push({
          level: 'mid',
          tag: '分段',
          target: '全文 1 段 · ' + out.sentences + ' 句',
          where: '',
          action: '按意思分成 3–5 段',
          how: '在话题转折处断段：立论一段、给证据一段、回应质疑一段。每段 2–4 句，长短错开。',
          impact: '段落均匀度'
        })
      }

      if (out.parallel > 0) {
        tips.push({
          level: 'mid',
          tag: '排比',
          target: '连续 ' + out.parallel + ' 句同开头',
          where: '',
          action: '破掉其中一个开头',
          how: '把其中一句改成倒装，或把主语换成宾语。整齐的排比是 AI 最明显的节奏特征之一。',
          impact: '句首趋同'
        })
      }

      for (const t of out.tics.slice(0, 2)) {
        tips.push({
          level: 'low',
          tag: 'AI 腔',
          target: t.word + ' ×' + t.count,
          where: '',
          action: '删掉这个收尾',
          how: '「' + t.word + '」这类总结句是模型写议论文的固定尾音。删掉，让上一句直接结束，读者反而接得住。',
          impact: '观感'
        })
      }

      if (!tips.length) {
        tips.push({
          level: 'low',
          tag: '整体',
          target: '各项指标都正常',
          where: '',
          action: '这段不用改',
          how: '句长、套话、句式、具体性、标点、段落都没有明显 AI 腔特征。真要再稳一点，就往里塞一两处只有你知道的细节。',
          impact: '—'
        })
      }

      return tips
    }

    function buildReport(out, store, model) {
      const cut = cutOf(store)
      const effCut = cut + (out.genreDelta || 0)
      const v = verdictOf(out.score, effCut)
      const d = diagnose(out)
      const rows = []
      const push = function (s) { rows.push(s == null ? '' : s) }

      push('# AI 文风检测报告')
      push()
      push('- 生成时间：' + new Date().toLocaleString('zh-CN'))
      push('- 篇幅：' + out.chars + ' 字 · ' + out.paragraphs + ' 段 · ' + out.sentences + ' 句')
      push('- 文体识别：' + (out.genreLabel || '议论文体') +
        (out.genreDelta ? '（分界按该文体平移 ' + (out.genreDelta > 0 ? '+' : '') + out.genreDelta + '，权重口径已调整）' : '（默认口径）'))
      push('- 判定分界：' + cut + (store && store.cut != null
        ? '（按你的 ' + store.feedback.length + ' 条反馈校准，当前样本准确率 ' + Math.round(store.acc * 100) + '%）'
        : '（默认值，未校准）') + '，本段生效分界 ' + effCut)
      push()
      push('## 结论')
      push()
      push('**' + out.score.toFixed(1) + ' / 100 —— ' + v.label + '**')
      push()
      push('## zhv3 模型判定')
      push()
      if (model && model.status === 'ok') {
        push('- ' + (model.ai >= 50 ? '疑似 AI 生成' : '更像人类') +
          '：整体 P(AI) ' + model.ai + '% · P(人类) ' + model.human + '%（推理 ' + model.ms + 'ms）')
        if (model.windows > 1) {
          push('- 全文滑动检测：' + model.windows + ' 个窗口，峰值 P(AI) ' + model.maxAi + '% 位于第 ' + model.maxStart + '–' + model.maxEnd + ' 字')
          push()
          push('| 窗口 | 字符范围 | P(AI) |')
          push('| --- | --- | --- |')
          for (const s of model.segs) {
            push('| ' + (model.segs.indexOf(s) + 1) + ' | 第 ' + s.start + '–' + s.end + ' 字 | ' + s.ai + '% |')
          }
          push()
        }
        const fu = fusionOf(out.score, effCut, model)
        if (fu) push('- 双引擎综合判定：**' + fu.label + '**')
        push('- 模型：yuchuantian/AIGC_detector_zhv3（ICLR 2024，针对 DeepSeek-V3、GPT-4 等新一代大模型训练），本地 ONNX 推理')
      } else if (model && model.status === 'checking') {
        push('- 模型检测进行中……')
      } else if (model && model.status === 'missing') {
        push('- 模型尚未下载。在检测面板点「下载模型」（约 390 MB）后重新检测即可获得模型判定。')
      } else {
        push('- 模型服务未启动，本报告只有统计分数。启动方法：在插件目录下运行 node model_server.cjs')
      }
      push()
      push('## 分项')
      push()
      push('| 分项 | 分值 | 原始数据 |')
      push('| --- | --- | --- |')
      for (const item of out.sub) {
        const off = item.active === false
        push('| ' + item.key + ' | ' + (off ? '不适用' : item.value.toFixed(2)) + ' | ' + subRawText(out, item.key) + ' |')
      }
      push()
      push('## 逐句明细')
      push()
      const shown = out.sentenceRows.slice(0, 80)
      push('| # | 字数 | 开头 | 句内 AI 值 | 命中 | 标记 | 句 |')
      push('| --- | --- | --- | --- | --- | --- | --- |')
      for (const r of shown) {
        const marks = []
        if (r.long) marks.push('长句')
        if (r.hits.length) marks.push('套话')
        if (r.patterns && r.patterns.length) marks.push('句式')
        if (r.tic.length) marks.push('AI 腔')
        const cell = r.text.length > 40 ? r.text.slice(0, 40) + '…' : r.text
        push('| ' + r.index + ' | ' + r.length + ' | ' + r.head + ' | ' + r.aiScore.toFixed(2) + ' | ' +
          ((r.hits.concat(r.patterns || [])).join('、') || '—') + ' | ' + (marks.join(' / ') || '—') + ' | ' + cell + ' |')
      }
      if (out.sentenceRows.length > shown.length) {
        push('| … | | | | | | 共 ' + out.sentenceRows.length + ' 句，此处只列前 ' + shown.length + ' 句 |')
      }
      push()
      push('## 命中的套话')
      push()
      if (out.hits.length) {
        for (const x of out.hits) {
          push('- ' + x.word + ' ×' + x.count + '（' + (x.tier === 1 ? '强' : x.tier === 2 ? '中' : '弱') + '信号，单次权重 ' + (x.weight / x.count).toFixed(1) + '）')
        }
      } else {
        push('- 未命中词表内的套话')
      }
      push()
      push('## AI 腔收束句')
      push()
      push(out.tics.length
        ? '- ' + out.tics.map(function (x) { return x.word + ' ×' + x.count }).join('、') + '（这类句式不计分，但是模型写议论文最明显的尾音）'
        : '- 未检出')
      push()
      push('## 诊断')
      push()
      for (const n of d.notes) push('- ' + n)
      push()
      if (d.advice.length) {
        push('## 改法')
        push()
        for (let i = 0; i < d.advice.length; i += 1) push((i + 1) + '. ' + d.advice[i])
        push()
      }
      push('## 指导建议')
      push()
      const tips = buildGuidance(out)
      for (const g of tips) {
        push('### ' + g.action + '｜' + g.tag)
        push()
        if (g.target) push('- 对象：' + g.target)
        if (g.where) push('- 原句：「' + g.where + '」')
        push('- 做法：' + g.how)
        if (g.impact && g.impact !== '—') push('- 预计影响：' + g.impact)
        push()
      }
      push('---')
      push()
      push('分数是启发式统计，不是知网或任何商业 AIGC 检测器的结论；高分说明统计特征像 AI，不等于学术不端。')
      return rows.join('\n')
    }

    /* ----------------------------------------------------------------- *
     *  样式
     * ----------------------------------------------------------------- */

    const C = {
      text: 'var(--dsw-alias-label-primary)',
      sub: 'var(--dsw-alias-label-secondary)',
      faint: 'var(--dsw-alias-label-tertiary)',
      border: 'var(--dsw-alias-border-l2)',
      card: 'var(--dsw-alias-bg-layer-2)'
    }

    const S = {
      page: { height: '100%', overflowY: 'auto', background: 'var(--dsw-alias-bg-base)' },
      wrap: { maxWidth: 860, margin: '0 auto', padding: '34px 26px 64px' },
      h1: { margin: 0, fontSize: 23, fontWeight: 650, letterSpacing: '-0.2px', color: C.text },
      lead: { marginTop: 9, fontSize: 13.5, lineHeight: 1.75, color: C.sub, maxWidth: 660 },
      card: { marginTop: 20, padding: 18, borderRadius: 14, background: C.card, border: '1px solid ' + C.border },
      ta: {
        width: '100%', minHeight: 208, boxSizing: 'border-box', resize: 'vertical',
        border: 'none', outline: 'none', background: 'transparent', color: C.text,
        fontSize: 15, lineHeight: 1.85, fontFamily: 'inherit'
      },
      row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
      btn: {
        height: 34, padding: '0 18px', borderRadius: 9, border: '1px solid transparent',
        background: 'var(--dsw-alias-label-primary)', color: 'var(--dsw-alias-bg-base)',
        fontSize: 13.5, fontWeight: 600, cursor: 'pointer'
      },
      btnGhost: {
        height: 34, padding: '0 14px', borderRadius: 9, border: '1px solid ' + C.border,
        background: 'transparent', color: C.sub, fontSize: 13.5, cursor: 'pointer'
      },
      count: { marginLeft: 'auto', fontSize: 12.5, color: C.faint, fontVariantNumeric: 'tabular-nums' },
      cardTitle: { fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 10 }
    }

    function tabStyle(active) {
      return {
        height: 30,
        padding: '0 14px',
        borderRadius: 8,
        cursor: 'pointer',
        fontSize: 13,
        border: '1px solid ' + (active ? C.border : 'transparent'),
        background: active ? 'var(--dsw-alias-bg-layer-3)' : 'transparent',
        color: active ? C.text : C.sub
      }
    }

    const SAMPLE = '首先，植物之间的信息交流机制具有重要意义。值得注意的是，菌根网络不仅为树木提供了养分，而且在生态系统中发挥着重要作用。随着研究的深入，我们不难发现，这一现象为理解森林生态提供了新的视角。综上所述，植物社交网络的研究具有重要的现实意义。'

    const el = function (tag, props) {
      const kids = []
      for (let i = 2; i < arguments.length; i += 1) {
        const v = arguments[i]
        if (v == null || v === false) continue
        kids.push(v)
      }
      return h.apply(null, [tag, props].concat(kids))
    }

    function Bar(props) {
      return el('div', {
        style: { flex: 1, height: 7, borderRadius: 999, background: 'var(--dsw-alias-bg-layer-3)', overflow: 'hidden' }
      }, el('div', {
        style: {
          width: Math.round(props.value * 100) + '%', height: '100%', borderRadius: 999,
          background: props.color, transition: 'width .35s ease'
        }
      }))
    }

    /* ----------------------------------------------------------------- *
     *  侧栏入口图标
     * ----------------------------------------------------------------- */

    function PanelIcon(props) {
      const size = (props && props.size) || 20
      return el('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        'aria-hidden': 'true', focusable: 'false'
      },
        el('rect', { x: 3.6, y: 2.6, width: 16.8, height: 18.8, rx: 3.4, stroke: 'currentColor', strokeWidth: 1.6 }),
        el('rect', { x: 6.9, y: 6.2, width: 10.2, height: 1.7, rx: 0.85, fill: 'currentColor' }),
        el('rect', { x: 6.9, y: 9.6, width: 7.4, height: 1.7, rx: 0.85, fill: 'currentColor', opacity: 0.55 }),
        el('rect', { x: 6.9, y: 14.4, width: 2, height: 4.2, rx: 1, fill: 'currentColor', opacity: 0.5 }),
        el('rect', { x: 10.4, y: 12.8, width: 2, height: 5.8, rx: 1, fill: 'currentColor', opacity: 0.75 }),
        el('rect', { x: 13.9, y: 13.9, width: 2, height: 4.7, rx: 1, fill: 'currentColor' })
      )
    }

    /* ----------------------------------------------------------------- *
     *  主面板
     * ----------------------------------------------------------------- */

    function CheckerPage() {
      const [text, setText] = useState('')
      const [out, setOut] = useState(null)
      const [store, setStore] = useState(loadStore)
      const [newWord, setNewWord] = useState('')
      const [view, setView] = useState('brief')
      const [copied, setCopied] = useState('')
      const [model, setModel] = useState({ status: 'idle' })

      const chars = useMemo(function () { return text.replace(/\s+/g, '').length }, [text])
      const cut = cutOf(store)

      function commit(next) {
        setStore(next)
        saveStore(next)
        if (out) setOut(analyze(text, next))
      }

      function run() {
        if (!text.trim()) return
        setOut(analyze(text, store))
        runModel()
      }

      function runModel() {
        setModel({ status: 'checking' })
        fetch('http://127.0.0.1:8899/detect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: text.slice(0, 50000) })
        }).then(function (r) { return r.json() }).then(function (d) {
          if (d && d.error) {
            if (d.error === 'model-not-ready') { setModel({ status: 'missing' }); return }
            setModel({ status: 'down' }); return
          }
          setModel({
            status: 'ok', ai: d.ai, human: d.human, ms: d.ms,
            windows: d.windows, maxAi: d.maxAi, maxStart: d.maxStart, maxEnd: d.maxEnd, segs: d.segs
          })
        }).catch(function () {
          setModel({ status: 'down' })
        })
      }

      let downloadTimer = null
      function downloadModel() {
        if (downloadTimer) return
        setModel({ status: 'missing', downloading: true })
        fetch('http://127.0.0.1:8899/download-model', { method: 'POST' }).then(function (r) { return r.json() }).catch(function () {})
        downloadTimer = setInterval(function () {
          fetch('http://127.0.0.1:8899/health').then(function (r) { return r.json() }).then(function (h) {
            if (h.loaded) {
              clearInterval(downloadTimer); downloadTimer = null
              setModel({ status: 'checking' })
              runModel()
              return
            }
            setModel({ status: 'missing', downloading: true, stage: h.stage, file: h.file, pct: h.pct })
          }).catch(function () {
            clearInterval(downloadTimer); downloadTimer = null
            setModel({ status: 'down' })
          })
        }, 1500)
      }

      function clear() {
        setText('')
        setOut(null)
        setModel({ status: 'idle' })
      }

      function toggleWord(word) {
        const banned = store.banned.indexOf(word) >= 0
          ? store.banned.filter(function (x) { return x !== word })
          : store.banned.concat([word])
        commit(Object.assign({}, store, { banned: banned }))
      }

      function addWord() {
        const w = newWord.trim()
        if (!w) return
        const banned = store.banned.filter(function (x) { return x !== w })
        const added = store.added.indexOf(w) >= 0 ? store.added : store.added.concat([w])
        setNewWord('')
        commit(Object.assign({}, store, { added: added, banned: banned }))
      }

      function feedback(label) {
        if (!out) return
        const entry = {
          ts: Date.now(),
          score: Math.round(out.score * 10) / 10,
          label: label,
          chars: out.chars,
          subs: out.sub.map(function (x) { return Math.round(x.value * 100) / 100 })
        }
        const list = store.feedback.slice()
        const last = list[list.length - 1]
        if (last && Math.abs(last.score - entry.score) < 0.05 && last.chars === entry.chars) list.pop()
        list.push(entry)
        const trimmed = list.slice(-MAX_FEEDBACK)
        const learned = learnCut(trimmed)
        commit(Object.assign({}, store, {
          feedback: trimmed,
          cut: learned ? learned.cut : null,
          acc: learned ? learned.acc : null
        }))
      }

      function resetLearning() {
        commit({ feedback: [], banned: [], added: [], cut: null, acc: null })
      }

      function copyReport() {
        if (!out) return
        let md = ''
        try {
          md = buildReport(out, store, model)
        } catch (e) {
          setCopied('报告生成失败')
          return
        }
        try {
          navigator.clipboard.writeText(md).then(function () {
            setCopied('已复制完整报告')
            setTimeout(function () { setCopied('') }, 2400)
          }).catch(function () {
            setCopied('复制失败：浏览器拒绝剪贴板')
          })
        } catch (e) {
          setCopied('复制失败：浏览器拒绝剪贴板')
        }
      }

      const diag = out ? diagnose(out) : null
      const verdict = out ? verdictOf(out.score, cut + out.genreDelta) : null
      const learned = store.cut != null
      const aiCount = store.feedback.filter(function (s) { return s.label === 'ai' }).length
      const humanCount = store.feedback.length - aiCount
      const modelInfo = model.status === 'ok'
        ? (function () {
          const isAi = model.ai >= 50
          return {
            isAi: isAi,
            col: isAi ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)',
            label: isAi ? '疑似 AI 生成' : '更像人类'
          }
        })()
        : null
      const fusion = out && model.status === 'ok' ? fusionOf(out.score, cut + out.genreDelta, model) : null

      const tabBar = out
        ? el('div', { style: { marginTop: 22, display: 'flex', alignItems: 'center', gap: 6 } },
          el('button', { className: 'aigc-btn', style: tabStyle(view === 'brief'), onClick: function () { setView('brief') } }, '概览'),
          el('button', { className: 'aigc-btn', style: tabStyle(view === 'detail'), onClick: function () { setView('detail') } }, '详细报告'),
          copied
            ? el('div', { style: { marginLeft: 'auto', fontSize: 12.5, color: 'var(--dsw-alias-state-success-primary)' } }, copied)
            : null
        )
        : null

      const detailCards = out
        ? el('div', null,

          el('div', { style: S.card },
            el('div', { style: S.cardTitle }, '分项原始数据'),
            el('div', { style: { display: 'grid', gap: 10 } },
              out.sub.map(function (it, i) {
                return el('div', { key: 'd' + i, style: { display: 'flex', gap: 14, alignItems: 'baseline', fontSize: 12.5, lineHeight: 1.7 } },
                  el('div', { style: { width: 78, flexShrink: 0, color: C.sub } }, it.key),
                  el('div', { style: { color: it.active === false ? C.faint : C.text } }, subRawText(out, it.key))
                )
              })
            )
          ),

          el('div', { style: S.card },
            el('div', { style: S.cardTitle }, '原文标注'),
            el('div', { style: { fontSize: 13.5, lineHeight: 1.95, color: C.sub, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } },
              highlightParts(text, out.hits.map(function (x) { return x.word }).concat(['——'])).map(function (p, i) {
                return p.mark
                  ? el('mark', {
                    key: 'm' + i,
                    style: {
                      background: 'var(--dsw-alias-state-warn-secondary)',
                      color: 'var(--dsw-alias-label-primary)',
                      borderRadius: 3, padding: '0 2px'
                    }
                  }, p.text)
                  : el('span', { key: 't' + i }, p.text)
              })
            ),
            el('div', { style: { marginTop: 12, fontSize: 12, color: C.faint } }, '高亮的是词表命中的套话与破折号。')
          ),

          el('div', { style: S.card },
            el('div', { style: S.cardTitle }, '逐句明细（前 60 句 · 句内 AI 值）'),
            out.sentenceRows.length
              ? el('div', { style: { display: 'grid', gap: 6, maxHeight: 470, overflowY: 'auto' } },
                out.sentenceRows.slice(0, 60).map(function (r) {
                  const marks = r.hits.concat(r.patterns || []).slice(0, 2).join('·')
                  const hot = r.aiScore >= 0.6
                  return el('div', {
                    key: 's' + r.index,
                    style: {
                      display: 'flex', alignItems: 'baseline', gap: 10, fontSize: 12.5,
                      paddingBottom: 5, borderBottom: '1px solid ' + C.border
                    }
                  },
                    el('div', { style: { width: 26, flexShrink: 0, color: C.faint, fontVariantNumeric: 'tabular-nums' } }, r.index + '.'),
                    el('div', {
                      style: { flex: 1, lineHeight: 1.65, color: hot ? 'var(--dsw-alias-state-warn-primary)' : C.sub }
                    }, r.text),
                    el('div', { style: { width: 46, flexShrink: 0, textAlign: 'right', color: C.faint, fontVariantNumeric: 'tabular-nums' } }, r.length + ' 字'),
                    el('div', {
                      style: {
                        width: 32, flexShrink: 0, textAlign: 'right', fontVariantNumeric: 'tabular-nums',
                        color: hot ? 'var(--dsw-alias-state-warn-primary)' : C.faint
                      }
                    }, r.aiScore.toFixed(2)),
                    el('div', {
                      style: {
                        width: 96, flexShrink: 0, textAlign: 'right',
                        color: marks ? 'var(--dsw-alias-state-warn-primary)' : C.faint
                      }
                    }, marks || (r.tic.length ? 'AI 腔' : '—'))
                  )
                })
              )
              : el('div', { style: { fontSize: 12.5, color: C.faint } }, '没有切出完整句子。')
          ),

          el('div', { style: S.card },
            el('div', { style: S.cardTitle }, '指导建议（具体到句）'),
            el('div', { style: { display: 'grid', gap: 15 } },
              buildGuidance(out).map(function (g, i) {
                const col = g.level === 'high'
                  ? 'var(--dsw-alias-state-warn-primary)'
                  : g.level === 'mid' ? 'var(--dsw-alias-brand-primary)' : C.faint
                return el('div', {
                  key: 'g' + i,
                  style: { paddingLeft: 12, borderLeft: '2px solid ' + col }
                },
                  el('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                    el('div', { style: { fontSize: 13, fontWeight: 600, color: C.text } }, g.action),
                    el('div', {
                      style: {
                        fontSize: 11, color: col, border: '1px solid ' + col,
                        borderRadius: 999, padding: '1px 7px', lineHeight: 1.6
                      }
                    }, g.tag),
                    g.target ? el('div', { style: { fontSize: 11.5, color: C.faint } }, g.target) : null
                  ),
                  g.where
                    ? el('div', { style: { marginTop: 6, fontSize: 12.5, lineHeight: 1.7, color: C.faint, fontStyle: 'italic' } },
                      '「' + g.where + '」')
                    : null,
                  el('div', { style: { marginTop: 6, fontSize: 12.5, lineHeight: 1.8, color: C.sub } }, g.how),
                  g.impact && g.impact !== '—'
                    ? el('div', { style: { marginTop: 6, fontSize: 11.5, color: C.faint } }, '预计影响：' + g.impact)
                    : null
                )
              })
            )
          ),

          el('div', { style: S.card },
            el('div', { style: S.cardTitle }, '导出'),
            el('div', { style: { fontSize: 12.5, lineHeight: 1.75, color: C.sub } },
              '生成一份完整的 Markdown 报告：结论、分项原始数据、逐句明细、命中清单、诊断与改法。粘到笔记或文档里就能存档。'),
            el('div', { style: { marginTop: 12 } },
              el('button', { className: 'aigc-btn', style: S.btn, onClick: copyReport }, '复制完整报告')
            )
          )
        )
        : null

      return el('div', { style: S.page },
        el('style', null,
          '.aigc-btn{transition:opacity .15s ease,transform .15s ease}' +
          '.aigc-btn:hover{opacity:.84}' +
          '.aigc-btn:active{transform:translateY(1px)}' +
          '.aigc-chip{transition:opacity .15s ease}' +
          '.aigc-chip:hover{opacity:.7}'
        ),
        el('div', { style: S.wrap },

          el('div', { style: S.h1 }, TITLE),
          el('div', { style: S.lead },
            '把中文正文粘进来，看它的统计特征像不像 AI 直出；十项分项告诉你分高在哪、怎么改。', el('br'),
            '每次结果下面可以标「这是我写的 / 这像 AI 写的」，它会据此调整判定分界，并记住你划掉的误判词。'
          ),

          el('div', { style: S.card },
            el('textarea', {
              style: S.ta,
              value: text,
              placeholder: '粘贴要检测的段落……',
              spellCheck: false,
              onChange: function (e) { setText(e.target.value) }
            }),
            el('div', { style: S.row },
              el('button', { className: 'aigc-btn', style: S.btn, onClick: run }, '开始检测'),
              el('button', { className: 'aigc-btn', style: S.btnGhost, onClick: function () { setText(SAMPLE); setOut(null) } }, '载入示例'),
              el('button', { className: 'aigc-btn', style: S.btnGhost, onClick: clear }, '清空'),
              el('div', { style: S.count }, chars + ' 字')
            )
          ),

          out
            ? el('div', null,
              tabBar,
              view === 'brief'
                ? el('div', null,

              el('div', { style: S.card },
                el('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10 } },
                  el('div', {
                    style: { fontSize: 42, fontWeight: 700, lineHeight: 1, color: verdict.color, fontVariantNumeric: 'tabular-nums' }
                  }, out.score.toFixed(1)),
                  el('div', { style: { fontSize: 13, color: C.faint } }, '/ 100'),
                  el('div', {
                    style: {
                      marginLeft: 'auto', padding: '5px 12px', borderRadius: 999,
                      border: '1px solid ' + verdict.color, color: verdict.color,
                      fontSize: 12.5, fontWeight: 550, whiteSpace: 'nowrap'
                    }
                  }, verdict.label)
                ),

                model.status === 'idle'
                  ? null
                  : el('div', {
                    style: {
                      marginTop: 14, border: '1px solid var(--dsw-alias-border-l2)', borderRadius: 10,
                      padding: '10px 14px', background: 'var(--dsw-alias-bg-layer-1)'
                    }
                  },
                    model.status === 'checking'
                      ? el('div', { style: { fontSize: 12.5, color: C.sub } }, 'zhv3 模型检测中……')
                      : model.status === 'down'
                        ? el('div', null,
                          el('div', { style: { fontSize: 12.5, color: C.sub } }, 'zhv3 模型服务未启动，以上只有统计分数。'),
                          el('div', { style: { marginTop: 4, fontSize: 12, color: C.faint } },
                            '启动方法：在插件目录下运行 node model_server.cjs（默认监听 127.0.0.1:8899），再点「开始检测」。')
                        )
                        : model.status === 'missing'
                          ? (model.stage === 'failed'
                            ? el('div', null,
                              el('div', { style: { fontSize: 12.5, color: C.sub } }, '模型下载失败：' + (model.error || '未知错误')),
                              el('button', { className: 'aigc-btn', style: S.btnGhost, onClick: downloadModel, type: 'button' }, '重试下载')
                            )
                            : model.downloading
                              ? el('div', null,
                                el('div', { style: { fontSize: 12.5, color: C.sub } },
                                  model.pct === null || model.pct === undefined
                                    ? '正在下载 ' + (model.file || '模型') + ' …'
                                    : '正在下载 ' + (model.file || '模型') + '（' + model.pct + '%）…'),
                                el('div', {
                                  style: {
                                    marginTop: 8, height: 6, borderRadius: 999,
                                    background: 'var(--dsw-alias-bg-layer-3)', overflow: 'hidden'
                                  }
                                },
                                  el('div', {
                                    style: {
                                      width: Math.max(2, model.pct || 2) + '%', height: '100%', borderRadius: 999,
                                      background: 'var(--dsw-alias-brand-primary)', transition: 'width 1s ease'
                                    }
                                  })
                                )
                              )
                              : el('div', null,
                                el('div', { style: { fontSize: 12.5, color: C.sub } },
                                  'zhv3 模型尚未下载，以上只有统计分数。'),
                                el('button', { className: 'aigc-btn', style: S.btnGhost, onClick: downloadModel, type: 'button' },
                                  '下载模型（约 390 MB）'),
                                el('div', { style: { marginTop: 4, fontSize: 12, color: C.faint } },
                                  '模型来自 GitHub Release，仅首次下载一次，之后离线可用。')
                              )
                          )
                          : el('div', null,
                          el('div', { style: { display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' } },
                            el('div', { style: { fontSize: 13.5, fontWeight: 600, color: modelInfo.col } }, modelInfo.label),
                            el('div', { style: { fontSize: 12.5, color: C.sub } },
                              'P(AI) ' + model.ai + '% · P(人类) ' + model.human + '%'),
                            fusion
                              ? el('div', {
                                style: {
                                  marginLeft: 'auto', padding: '3px 10px', borderRadius: 999,
                                  border: '1px solid ' + fusion.color, color: fusion.color,
                                  fontSize: 12, fontWeight: 550
                                }
                              }, fusion.label)
                              : null
                          ),
                          model.windows > 1
                            ? el('div', { style: { marginTop: 6, fontSize: 12, color: C.sub } },
                              '全文滑动 ' + model.windows + ' 窗 · 峰值 P(AI) ' + model.maxAi + '% 在第 ' + model.maxStart + '–' + model.maxEnd + ' 字')
                            : null,
                          model.segs && model.segs.length > 1
                            ? el('div', { style: { marginTop: 8, display: 'flex', gap: 2, height: 12 } },
                              model.segs.map(function (s, i) {
                                const col = s.ai >= 50
                                  ? 'var(--dsw-alias-state-error-primary)'
                                  : (s.ai >= 30 ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)')
                                return el('div', {
                                  key: 'seg' + i,
                                  title: '第 ' + s.start + '–' + s.end + ' 字 · P(AI) ' + s.ai + '%',
                                  style: { flex: 1, borderRadius: 3, background: col, opacity: 0.25 + 0.75 * (s.ai / 100) }
                                })
                              })
                            )
                            : null,
                          el('div', { style: { marginTop: 6, fontSize: 12, color: C.faint } },
                            'zhv3 深度学习模型（ICLR 2024，针对 DeepSeek-V3、GPT-4 等新一代大模型训练）· ' + model.ms + 'ms')
                        )
                  ),

                el('div', { style: { marginTop: 14, height: 9, borderRadius: 999, background: 'var(--dsw-alias-bg-layer-3)', overflow: 'hidden', position: 'relative' } },
                  el('div', {
                    style: {
                      width: Math.max(2, Math.round(out.score)) + '%', height: '100%', borderRadius: 999,
                      background: verdict.color, transition: 'width .45s ease'
                    }
                  })
                ),

                el('div', { style: { marginTop: 10, fontSize: 12.5, color: C.faint } },
                  out.chars + ' 字 · ' + out.paragraphs + ' 段 · ' + out.sentences + ' 句 · 平均句长 ' +
                  out.avgSent.toFixed(1) + ' 字 · 破折号 ' + out.dash + ' 个'
                ),

                el('div', { style: { marginTop: 8, display: 'flex', alignItems: 'center', gap: 8 } },
                  el('div', {
                    style: {
                      padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 550,
                      border: '1px solid var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-brand-primary)'
                    }
                  }, '文体：' + out.genreLabel),
                  el('div', { style: { fontSize: 12, color: C.faint } },
                    out.genreDelta !== 0
                      ? '分界按该文体平移 ' + (out.genreDelta > 0 ? '+' : '') + out.genreDelta + '，权重口径已调整'
                      : '默认口径')
                ),

                !out.paraApplicable
                  ? el('div', { style: { marginTop: 8, fontSize: 12.5, color: C.faint } },
                    '只有一段，段落均匀度这一项不参与计分。按自然段粘贴能测得更全。')
                  : null,

                learned
                  ? el('div', { style: { marginTop: 8, fontSize: 12.5, color: 'var(--dsw-alias-brand-primary)' } },
                    '判定分界按你的 ' + store.feedback.length + ' 条反馈校准到 ' + cut + '（默认 45）。')
                  : null,

                el('div', { style: { marginTop: 20, display: 'grid', gap: 11 } },
                  out.sub.map(function (it) {
                    const off = it.active === false
                    return el('div', { key: it.key, style: { display: 'flex', alignItems: 'center', gap: 12 } },
                      el('div', { style: { width: 78, fontSize: 12.5, color: off ? C.faint : C.sub, flexShrink: 0 } }, it.key),
                      el(Bar, { value: off ? 0 : it.value, color: off ? 'var(--dsw-alias-border-l3)' : barColor(it.value) }),
                      el('div', {
                        style: { width: 38, textAlign: 'right', fontSize: 12, color: C.faint, fontVariantNumeric: 'tabular-nums' }
                      }, off ? '—' : it.value.toFixed(2))
                    )
                  })
                )
              ),

              el('div', { style: S.card },
                el('div', { style: S.cardTitle }, '诊断'),
                el('div', { style: { display: 'grid', gap: 9 } },
                  diag.notes.map(function (t, i) {
                    return el('div', {
                      key: 'n' + i,
                      style: { fontSize: 13, lineHeight: 1.8, color: C.sub, paddingLeft: 13, position: 'relative' }
                    },
                      el('span', {
                        style: { position: 'absolute', left: 0, top: 9, width: 5, height: 5, borderRadius: 999, background: C.faint }
                      }),
                      t
                    )
                  })
                ),

                out.hits.length
                  ? el('div', { style: { marginTop: 14, display: 'flex', flexWrap: 'wrap', gap: 7 } },
                    out.hits.map(function (x) {
                      return el('button', {
                        key: 'h' + x.word,
                        className: 'aigc-chip',
                        title: '点一下：这个词不是套话，从我的词表里划掉',
                        onClick: function () { toggleWord(x.word) },
                        style: {
                          height: 26, padding: '0 10px', borderRadius: 999, cursor: 'pointer',
                          border: '1px solid ' + (x.tier === 1 ? 'var(--dsw-alias-state-warn-primary)' : C.border),
                          background: 'transparent', color: x.tier === 1 ? 'var(--dsw-alias-state-warn-primary)' : C.sub,
                          fontSize: 12
                        }
                      }, x.word + ' ×' + x.count)
                    })
                  )
                  : null
              ),

              diag.advice.length
                ? el('div', { style: S.card },
                  el('div', { style: S.cardTitle }, '怎么改'),
                  el('div', { style: { display: 'grid', gap: 9 } },
                    diag.advice.map(function (t, i) {
                      return el('div', { key: 'a' + i, style: { display: 'flex', gap: 10, fontSize: 13, lineHeight: 1.8, color: C.sub } },
                        el('span', {
                          style: {
                            flexShrink: 0, width: 18, height: 18, marginTop: 2, borderRadius: 999,
                            background: 'var(--dsw-alias-bg-layer-3)', color: C.faint,
                            fontSize: 11, lineHeight: '18px', textAlign: 'center'
                          }
                        }, String(i + 1)),
                        el('span', null, t)
                      )
                    })
                  ),
                  el('div', { style: { marginTop: 12, fontSize: 12, color: C.faint } },
                    '要具体到哪一句、在哪断开、影响哪项指标，切「详细报告」看指导建议。')
                )
                : null,

              el('div', { style: S.card },
                el('div', { style: S.cardTitle }, '这次判得准吗'),

                el('div', { style: S.row },
                  el('button', {
                    className: 'aigc-btn', style: S.btn, onClick: function () { feedback('human') }
                  }, '这是我写的'),
                  el('button', {
                    className: 'aigc-btn', style: S.btnGhost, onClick: function () { feedback('ai') }
                  }, '这确实像 AI 写的')
                ),

                el('div', { style: { marginTop: 12, fontSize: 12.5, lineHeight: 1.75, color: C.faint } },
                  store.feedback.length
                    ? '已记录 ' + store.feedback.length + ' 条反馈（我写的 ' + humanCount + ' · AI ' + aiCount + '）。' +
                      (learned
                        ? '在当前样本上，分界 ' + cut + ' 的分辨准确率 ' + Math.round(store.acc * 100) + '%。'
                        : '再标 ' + (4 - store.feedback.length) + ' 条就能开始校准。')
                    : '标 4 条以上，它才开始校准；标得越多，分界越贴你的判断。'
                ),

                el('div', { style: { marginTop: 14, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
                  el('input', {
                    value: newWord,
                    placeholder: '补一个它没认出的套话词',
                    onChange: function (e) { setNewWord(e.target.value) },
                    onKeyDown: function (e) { if (e.key === 'Enter') addWord() },
                    style: {
                      flex: 1, minWidth: 200, height: 32, boxSizing: 'border-box', padding: '0 10px',
                      borderRadius: 8, border: '1px solid ' + C.border, background: 'transparent',
                      color: C.text, fontSize: 13, outline: 'none', fontFamily: 'inherit'
                    }
                  }),
                  el('button', { className: 'aigc-btn', style: S.btnGhost, onClick: addWord }, '加入词表'),
                  el('button', { className: 'aigc-btn', style: S.btnGhost, onClick: resetLearning }, '重置学习')
                ),

                store.banned.length
                  ? el('div', { style: { marginTop: 12, fontSize: 12.5, color: C.faint } },
                    '已划掉的词：' + store.banned.join('、') + '（再点一次可恢复）')
                  : null,

                store.added.length
                  ? el('div', { style: { marginTop: 6, fontSize: 12.5, color: C.faint } },
                    '自己加的套话：' + store.added.join('、'))
                  : null,

                el('div', { style: { marginTop: 12, fontSize: 12, lineHeight: 1.7, color: C.faint } },
                  '学习只存在这台电脑的浏览器里，不上传。它调整的是判定分界和你的词表，不改评分权重。')
              ),

              el('div', { style: { marginTop: 16, fontSize: 12, lineHeight: 1.7, color: C.faint } },
                '分数是启发式统计，不是知网或任何商业 AIGC 检测器的结论。高分说明统计特征像 AI，不等于学术不端。')
                )
                : detailCards
            )
            : el('div', { style: { marginTop: 18, fontSize: 12.5, color: C.faint } },
              learned
                ? '已按 ' + store.feedback.length + ' 条反馈把分界校准到 ' + cut + '。'
                : '提示：单段太短（几十字）时统计意义有限，建议一次给到 300 字以上。')
        )
      )
    }

    /* ----------------------------------------------------------------- *
     *  注册
     * ----------------------------------------------------------------- */

    return {
      inject: ['slots'],

      apply(ctx) {
        ctx.slots.inject('main', function () {
          return ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
            label: function () { return TITLE }
          }, CheckerPage)
        })

        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 900,
            label: function () { return TITLE }
          }, PanelIcon)
        })
      }
    }
  }
})
