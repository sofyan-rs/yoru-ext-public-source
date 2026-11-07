// @ts-check
// BacaKomik: thin wrapper over our own JSON API, which already speaks the contract.
(() => {
  const BASE = 'https://api-bacakomik.kurodev.org'
  const SITE = 'https://bacakomik.my'

  /** @param {string} path */
  async function get(path) {
    const res = await http.fetch({ url: BASE + path, headers: { Accept: 'application/json' } })
    let json = null
    try {
      json = JSON.parse(res.body)
    } catch (_) {}
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`${res.status} ${(json && json.error) || 'HTTP error'}: ${path}`)
    }
    if (!json || typeof json !== 'object') throw new Error(`Invalid JSON: ${path}`)
    return json
  }

  const str = (v) => (v == null || v === '' ? null : String(v))
  const num = (v) => (v == null || v === '' || !isFinite(Number(v)) ? null : Number(v))
  const lower = (v) => (v ? String(v).toLowerCase() : null)
  const enc = encodeURIComponent

  /** @returns {Series} */
  function toSeries(d) {
    return {
      slug: String(d.slug),
      title: String(d.title),
      // The API has one alternative title.
      altTitles: str(d.nativeTitle) && d.nativeTitle.trim() !== d.title ? [d.nativeTitle.trim()] : [],
      cover: str(d.cover),
      format: lower(d.format),
      status: lower(d.status),
      rating: num(d.rating),
      totalChapters: num(d.totalChapters),
    }
  }

  // Chapter pages live at /<site slug>-chapter-<n>/, but the site slug can differ
  // from ours (`883432-eleceed` -> `eleceed-chapter-1`) and numbers can be padded
  // (`00-1` = 0.1) or carry a tail (`179-end`, `1053a`, `92-1-90-5`), so read the
  // real link off the series page. A whole number also takes a range or an
  // alternate number (`91-93`, `253-203`) when no exact link exists. Falls back to it.
  /** @param {string} series @param {number} number */
  async function chapterUrl(series, number) {
    try {
      const res = await http.fetch({ url: series })
      const re = /href="(https:\/\/bacakomik\.my\/[^"]+?-chapter-(\d+)(?:-(\d+))?([^"\/]*)\/?)"/g
      let loose = null
      let m
      while ((m = re.exec(res.body || ''))) {
        // A tail stuck to the number (`1053a`, `1002hq`) is a part or a copy.
        const glued = /^[a-z]/i.test(m[4])
        if (!glued && Number(`${m[2]}.${m[3] || 0}`) === number) return m[1]
        // A short second number is a decimal (`1053-5`), not a range. Lowest link
        // wins, so `1053a` beats `1053b` in a newest-first list.
        const whole = !m[3] || m[3].length >= m[2].length
        if (whole && Number(m[2]) === number && (!loose || m[1] < loose)) loose = m[1]
      }
      if (loose) return loose
      // Some links carry no `-chapter-<n>` at all (`<site slug>/`, `<site slug>-2/`),
      // so take the number from the list entry's text: `Chapter <chapter> 2 </chapter>`.
      const item = /class="lchx"><a href="(https:\/\/bacakomik\.my\/[^"]+)">\s*Chapter\s*<chapter>\s*(\d+(?:[.,]\d+)?)(?:\s|<)/g
      while ((m = item.exec(res.body || ''))) {
        if (Number(m[2].replace(',', '.')) === number) return m[1]
      }
    } catch (_) {}
    return series
  }

  // The API's image list can go stale: old image hosts answer every request with
  // a "Baca Komik Ini Di BACAKOMIK.CO" placeholder (solo-leveling). The chapter
  // page always points at the live hosts, so read the images there. [] = use the API's.
  /** @param {string} slug @param {number} number @returns {Promise<string[]>} */
  async function siteImages(slug, number) {
    const series = `${SITE}/komik/${enc(slug)}/`
    const url = await chapterUrl(series, number)
    return url === series ? [] : pageImages(url)
  }

  // Images in a chapter page's reader block, [] when the page has none.
  /** @param {string} url @returns {Promise<string[]>} */
  async function pageImages(url) {
    try {
      const res = await http.fetch({ url })
      const body = res.body || ''
      const start = body.indexOf('id="chimg')
      if (res.status !== 200 || start < 0) return []
      const end = body.indexOf('<script', start)
      const reader = body.slice(start, end < 0 ? body.length : end)
      const images = []
      const re = /data-lazy-src="(https?:\/\/[^"]+)"/g
      let m
      // Folders can hold spaces (`179 End`).
      while ((m = re.exec(reader))) images.push(m[1].replace(/ /g, '%20'))
      return images
    } catch (_) {
      return []
    }
  }

  /** @param {string} url */
  const host = (url) => (url.match(/^https?:\/\/([^\/]+)/) || [])[1] || ''

  // When the site's own link to a chapter is broken (`<site slug>/` can land on
  // the series archive instead), read the chapter post's images over WordPress
  // REST. Those name an origin host (`master.komikcdn.me`) that answers 403;
  // the site serves the same paths from other hosts, so borrow the hosts another
  // chapter page of the series uses. [] = no luck.
  /** @param {string} slug @param {number} postId @returns {Promise<string[]>} */
  async function postImages(slug, postId) {
    try {
      const res = await http.fetch({ url: `${SITE}/wp-json/wp/v2/posts/${postId}?_fields=content` })
      if (res.status !== 200) return []
      const html = (JSON.parse(res.body).content || {}).rendered || ''
      const images = []
      const re = /<img[^>]+?src="(https?:\/\/[^"]+)"/g
      let m
      while ((m = re.exec(html))) images.push(m[1].replace(/ /g, '%20'))
      if (!images.length) return []

      const list = await http.fetch({ url: `${SITE}/komik/${enc(slug)}/` })
      const links = []
      const item = /class="lchx"><a href="(https:\/\/bacakomik\.my\/[^"]+)"/g
      while ((m = item.exec(list.body || ''))) links.push(m[1])
      for (const link of links.slice(0, 3)) {
        const live = (await pageImages(link)).map(host)
        const hosts = [...new Set(live)]
        if (!hosts.length) continue
        return images.map((u, i) =>
          hosts.includes(host(u)) ? u : u.replace(/^(https?:\/\/)[^\/]+/, `$1${hosts[i % hosts.length]}`),
        )
      }
    } catch (_) {}
    return []
  }

  const ALL = { value: '', label: 'All' }

  // First value of a group, '' / missing = no filter.
  const pick = (f, key) => (f && f[key] && f[key][0]) || null

  defineExtension({
    async filters() {
      const { data } = await get('/genres')
      return [
        {
          key: 'sort',
          label: 'Sort',
          type: 'select',
          default: 'latest',
          options: [
            { value: 'latest', label: 'Latest update' },
            { value: 'newseries', label: 'New series' },
            { value: 'popular', label: 'Popular' },
            { value: 'az', label: 'A–Z' },
            { value: 'za', label: 'Z–A' },
          ],
        },
        {
          key: 'format',
          label: 'Format',
          type: 'select',
          quick: true,
          options: [
            ALL,
            { value: 'manga', label: 'Manga' },
            { value: 'manhwa', label: 'Manhwa' },
            { value: 'manhua', label: 'Manhua' },
            { value: 'comic', label: 'Comic' },
          ],
        },
        {
          key: 'status',
          label: 'Status',
          type: 'select',
          options: [
            ALL,
            { value: 'ongoing', label: 'Ongoing' },
            { value: 'completed', label: 'Completed' },
            { value: 'hiatus', label: 'Hiatus' },
          ],
        },
        {
          key: 'type',
          label: 'Type',
          type: 'select',
          options: [ALL, { value: 'project', label: 'Project' }, { value: 'mirror', label: 'Mirror' }],
        },
        {
          key: 'genre',
          label: 'Genre',
          type: 'multi',
          options: data.map((g) => ({ value: String(g.id), label: String(g.name) })),
        },
      ]
    },
    home: { featured: { sort: ['newseries'] }, latest: { sort: ['latest'] } },

    async browse({ page, limit, query, filters }) {
      const genres = ((filters && filters.genre) || []).filter(Boolean)
      const q = qs({
        page: page || 1,
        limit,
        q: query ? query.trim() : null,
        sort: pick(filters, 'sort'),
        status: pick(filters, 'status'),
        format: pick(filters, 'format'),
        type: pick(filters, 'type'),
        genre: genres.length ? genres.join(',') : null,
      })
      const { data, meta } = await get('/series' + (q ? '?' + q : ''))
      return {
        items: data.map(toSeries),
        hasNext: !!meta && meta.page < meta.lastPage,
      }
    },

    webUrl(slug, number) {
      const series = `${SITE}/komik/${enc(slug)}/`
      return number == null ? series : chapterUrl(series, Number(number))
    },

    async series(slug) {
      const { data: d } = await get(`/series/${enc(slug)}`)
      return {
        ...toSeries(d),
        nativeTitle: str(d.nativeTitle),
        releaseDate: str(d.releaseDate),
        author: str(d.author),
        synopsis: str(d.synopsis),
        genres: (d.genres || []).map((g) => ({ id: String(g.id), name: String(g.name) })),
      }
    },

    async chapters(slug) {
      const { data } = await get(`/series/${enc(slug)}/chapters`)
      return data.map((c) => ({ number: Number(c.number), createdAt: str(c.createdAt) }))
    },

    async chapter(slug, number) {
      const [{ data: d }, page] = await Promise.all([
        get(`/series/${enc(slug)}/chapters/${enc(String(number))}`),
        siteImages(slug, Number(number)),
      ])
      const site = page.length || d.id == null ? page : await postImages(slug, d.id)
      return {
        number: Number(d.number),
        title: str(d.title),
        prev: num(d.prev),
        next: num(d.next),
        images: site.length ? site : (d.images || []).map(String),
      }
    },
  })
})()
