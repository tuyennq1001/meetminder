const SHOWCASE_ITEMS = [
  {
    id: 'live',
    label: 'Phiên dịch Trực tiếp',
    image: 'user_manual/meetminder_live.png',
    alt: 'Màn hình phiên dịch trực tiếp theo thời gian thực của Meet Minder',
    title: 'Phiên dịch song ngữ theo thời gian thực',
    description:
      'Thu đồng thời tiếng từ loa cuộc họp và giọng nói từ micro của bạn, hiển thị câu gốc và bản dịch gần như ngay lập tức.',
    bullets: [
      'Chuyển nguồn thu linh hoạt: chỉ thu loa máy, chỉ thu micro, hoặc kết hợp cả hai (mặc định).',
      'Chọn dịch trực tiếp từng câu (Gemini 4 Live Translate) hoặc gom tối đa 6 câu để dịch liền mạch theo ngữ cảnh.',
      'Từ điển thuật ngữ dùng chung Việt ↔ Nhật giúp giữ chính xác tên riêng và từ chuyên ngành của dự án.'
    ]
  },
  {
    id: 'minutes',
    label: 'Biên bản AI',
    image: 'user_manual/session_minutes.png',
    alt: 'Màn hình Biên bản cuộc họp tự động tạo bởi AI trong Meet Minder',
    title: 'Tự động tạo Biên bản cuộc họp chuyên nghiệp',
    description:
      'AI tổng hợp từ nội dung hội thoại và ghi chú của bạn để tạo báo cáo Markdown rõ ràng: tóm tắt mục tiêu, các quyết định đã chốt và danh sách việc cần làm.',
    bullets: [
      'Hỗ trợ xuất biên bản bằng Tiếng Việt, English hoặc 日本語.',
      'Tùy chỉnh sẵn mẫu yêu cầu (Prompt) cho từng loại cuộc họp như họp đầu ngày, rà soát kỹ thuật hay trao đổi khách hàng.',
      'Tạo lại biên bản chỉ với 1 lần bấm khi bạn bổ sung thêm ghi chú hoặc chạy nhận diện lại âm thanh.'
    ]
  },
  {
    id: 'notes',
    label: 'Ghi chú Obsidian',
    image: 'user_manual/session_notes.png',
    alt: 'Trình soạn thảo ghi chú Markdown CodeMirror 6 trong Meet Minder',
    title: 'Ghi chú Markdown phong cách Obsidian (CodeMirror 6)',
    description:
      'Mở nhanh khung ghi chú (⌘ N) ngay trong lúc họp để gõ Markdown mượt mà, xem trước trực tiếp và đánh dấu danh sách việc cần làm.',
    bullets: [
      'Thanh công cụ hỗ trợ đầy đủ tiêu đề, danh sách, khối mã nguồn và ô tick công việc [ ] / [x].',
      'Có chế độ chỉ đọc để tránh vô tình gõ nhầm làm thay đổi ghi chú đã lưu.',
      'Tự động lưu thành tệp .md ngay trên ổ cứng máy bạn.'
    ]
  },
  {
    id: 'logs',
    label: 'Lời thoại & Âm thanh',
    image: 'user_manual/session_logs.png',
    alt: 'Màn hình Nhật ký hội thoại song ngữ và thanh phát lại âm thanh đồng bộ',
    title: 'Nhật ký hội thoại & Nghe lại đồng bộ theo từng câu',
    description:
      'Nhấn vào bất kỳ câu thoại nào để phát đúng đoạn ghi âm tương ứng, sửa trực tiếp câu bị nhận diện sai hoặc chạy chép lời lại từ file âm thanh.',
    bullets: [
      'Lưu lại tối đa 10 phiên bản bản chép lời (transcript) mỗi khi bạn chạy nhận diện lại từ file ghi âm.',
      'Nhấn 1 lần để xuất gói .zip (gồm file âm thanh gốc, .txt, .srt và biên bản .md) hoặc xuất riêng file âm thanh.',
      'Hỗ trợ đưa file ghi âm có sẵn vào ứng dụng (.mp3, .m4a, .wav, .aac, .ogg, .flac).'
    ]
  },
  {
    id: 'search',
    label: 'Quản lý & Tìm kiếm',
    image: 'user_manual/meeting-search-dev.png',
    alt: 'Màn hình quản lý danh sách cuộc họp và tìm kiếm toàn văn',
    title: 'Phân loại theo Khách hàng, Dự án & Tìm kiếm toàn văn',
    description:
      'Tách biệt cuộc họp Công việc và Cá nhân, gắn thông tin khách hàng, dự án, danh mục và nhãn để tra cứu lại dễ dàng.',
    bullets: [
      'Tìm kiếm xuyên suốt tiêu đề cuộc họp, nội dung hội thoại và ghi chú đã lưu.',
      'Lọc nhanh phạm vi hiển thị theo Công việc, Cá nhân hoặc Tất cả.',
      'Quản lý tập trung danh sách Khách hàng, Dự án, Danh mục và Nhãn ngay trong Cài đặt.'
    ]
  },
  {
    id: 'backup',
    label: 'Sao lưu qua Git',
    image: 'user_manual/setting_backup.png',
    alt: 'Màn hình cấu hình Tự động Sao lưu qua Git trong Meet Minder',
    title: 'Tự động sao lưu qua Git — Không lo mất dữ liệu',
    description:
      'Kết nối thư mục lưu trữ với Git để tự động lưu phiên bản ngay khi kết thúc cuộc họp (⌘ T) và đẩy định kỳ lên kho Git riêng tư của bạn.',
    bullets: [
      'Hỗ trợ GitHub, GitLab, Bitbucket với lịch đồng bộ định kỳ (15, 30 hoặc 60 phút).',
      'Tự động loại trừ file ghi âm nặng và API Key khỏi Git để vừa bảo mật, vừa tiết kiệm dung lượng.',
      'Xem trực tiếp 5 lần đẩy dữ liệu gần nhất, mã commit và trạng thái đồng bộ ngay trong Cài đặt.'
    ]
  }
];

function setupCopyInstall() {
  const copyBtn = document.getElementById('copyInstallBtn');
  const commandEl = document.getElementById('installCommand');
  if (!copyBtn || !commandEl) return;

  let resetTimer = null;
  copyBtn.addEventListener('click', async () => {
    const commandText = commandEl.textContent.trim();
    try {
      await navigator.clipboard.writeText(commandText);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = commandText;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }

    copyBtn.textContent = 'Đã sao chép ✓';
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      copyBtn.textContent = 'Sao chép lệnh';
    }, 2200);
  });
}

function setupMobileMenu() {
  const toggle = document.getElementById('menuToggle');
  const nav = document.getElementById('primaryNav');
  if (!toggle || !nav) return;

  const closeMenu = () => {
    nav.classList.remove('is-open');
    toggle.setAttribute('aria-expanded', 'false');
  };

  toggle.addEventListener('click', () => {
    const isOpen = nav.classList.toggle('is-open');
    toggle.setAttribute('aria-expanded', String(isOpen));
  });

  nav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', closeMenu);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('is-open')) {
      closeMenu();
      toggle.focus();
    }
  });
}

function setupShowcase() {
  const tabs = Array.from(document.querySelectorAll('[data-showcase-tab]'));
  const imgEl = document.getElementById('showcaseImage');
  const titleEl = document.getElementById('showcaseTitle');
  const descEl = document.getElementById('showcaseDesc');
  const bulletsEl = document.getElementById('showcaseBullets');
  const openBtn = document.getElementById('showcaseOpenBtn');
  if (!tabs.length || !imgEl || !titleEl || !descEl || !bulletsEl || !openBtn) return;

  let activeIndex = 0;

  const renderSlide = (index) => {
    const item = SHOWCASE_ITEMS[index] || SHOWCASE_ITEMS[0];
    activeIndex = index;

    tabs.forEach((tab, idx) => {
      const selected = idx === index;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });

    imgEl.src = item.image;
    imgEl.alt = item.alt;
    titleEl.textContent = item.title;
    descEl.textContent = item.description;

    bulletsEl.innerHTML = '';
    item.bullets.forEach((text) => {
      const li = document.createElement('li');
      const check = document.createElement('span');
      check.className = 'bullet-check';
      check.setAttribute('aria-hidden', 'true');
      check.textContent = '✓';
      const span = document.createElement('span');
      span.textContent = text;
      li.append(check, span);
      bulletsEl.appendChild(li);
    });
  };

  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => renderSlide(index));
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        const next = (index + 1) % tabs.length;
        renderSlide(next);
        tabs[next].focus();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        const prev = (index - 1 + tabs.length) % tabs.length;
        renderSlide(prev);
        tabs[prev].focus();
      }
    });
  });

  const lightbox = setupLightbox(() => activeIndex, renderSlide);
  openBtn.addEventListener('click', () => lightbox.open(activeIndex, openBtn));
}

function setupLightbox(getCurrentIndex, onSyncIndex) {
  const modal = document.getElementById('lightboxModal');
  const titleEl = document.getElementById('lightboxTitle');
  const imgEl = document.getElementById('lightboxImg');
  const closeBtn = document.getElementById('lightboxCloseBtn');
  const prevBtn = document.getElementById('lightboxPrevBtn');
  const nextBtn = document.getElementById('lightboxNextBtn');
  if (!modal || !titleEl || !imgEl || !closeBtn || !prevBtn || !nextBtn) {
    return { open: () => {} };
  }

  let currentIndex = 0;
  let lastTrigger = null;

  const showItem = (index) => {
    currentIndex = (index + SHOWCASE_ITEMS.length) % SHOWCASE_ITEMS.length;
    const item = SHOWCASE_ITEMS[currentIndex];
    titleEl.textContent = `${item.label} — ${item.title}`;
    imgEl.src = item.image;
    imgEl.alt = item.alt;
    if (typeof onSyncIndex === 'function') {
      onSyncIndex(currentIndex);
    }
  };

  const close = () => {
    if (modal.hidden) return;
    modal.hidden = true;
    document.body.style.overflow = '';
    if (lastTrigger && typeof lastTrigger.focus === 'function') {
      lastTrigger.focus();
    }
  };

  const open = (index, triggerEl) => {
    lastTrigger = triggerEl || document.activeElement;
    showItem(typeof index === 'number' ? index : getCurrentIndex());
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    closeBtn.focus();
  };

  closeBtn.addEventListener('click', close);
  prevBtn.addEventListener('click', () => showItem(currentIndex - 1));
  nextBtn.addEventListener('click', () => showItem(currentIndex + 1));

  modal.addEventListener('click', (event) => {
    if (event.target === modal) {
      close();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (modal.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      showItem(currentIndex + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      showItem(currentIndex - 1);
    } else if (event.key === 'Tab') {
      const focusable = [prevBtn, nextBtn, closeBtn];
      const currentIdx = focusable.indexOf(document.activeElement);
      if (event.shiftKey) {
        if (currentIdx <= 0) {
          event.preventDefault();
          focusable[focusable.length - 1].focus();
        }
      } else if (currentIdx === focusable.length - 1) {
        event.preventDefault();
        focusable[0].focus();
      }
    }
  });

  return { open };
}

function setupTableFilters() {
  setupSingleTableFilter({
    pillSelector: '[data-engine-filter]',
    rowSelector: '#engineTableBody tr[data-tags]',
    countSelector: '#engineCount',
    emptySelector: '#engineEmptyRow',
    resetSelector: '#engineResetBtn',
    totalLabel: 'công cụ AI'
  });

  setupShortcutFilter();
}

function setupSingleTableFilter({
  pillSelector,
  rowSelector,
  countSelector,
  emptySelector,
  resetSelector,
  totalLabel
}) {
  const pills = Array.from(document.querySelectorAll(pillSelector));
  const rows = Array.from(document.querySelectorAll(rowSelector));
  const countEl = document.querySelector(countSelector);
  const emptyRow = document.querySelector(emptySelector);
  const resetBtn = document.querySelector(resetSelector);
  if (!pills.length || !rows.length) return;

  const applyFilter = (filterKey) => {
    let visibleCount = 0;
    pills.forEach((pill) => {
      const active = pill.dataset.engineFilter === filterKey;
      pill.setAttribute('aria-pressed', String(active));
    });

    rows.forEach((row) => {
      const tags = (row.dataset.tags || '').split(/\s+/);
      const show = filterKey === 'all' || tags.includes(filterKey);
      row.hidden = !show;
      if (show) visibleCount += 1;
    });

    if (countEl) {
      countEl.textContent = `Hiển thị ${visibleCount}/${rows.length} ${totalLabel}`;
    }
    if (emptyRow) {
      emptyRow.hidden = visibleCount > 0;
    }
  };

  pills.forEach((pill) => {
    pill.addEventListener('click', () => applyFilter(pill.dataset.engineFilter || 'all'));
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', () => applyFilter('all'));
  }

  applyFilter('all');
}

function setupShortcutFilter() {
  const pills = Array.from(document.querySelectorAll('[data-shortcut-filter]'));
  const rows = Array.from(document.querySelectorAll('#shortcutTableBody tr[data-category]'));
  const searchInput = document.getElementById('shortcutSearchInput');
  const countEl = document.getElementById('shortcutCount');
  const emptyRow = document.getElementById('shortcutEmptyRow');
  const resetBtn = document.getElementById('shortcutResetBtn');
  if (!pills.length || !rows.length || !searchInput) return;

  let activeCategory = 'all';

  const apply = () => {
    const query = searchInput.value.trim().toLowerCase();
    let visibleCount = 0;

    pills.forEach((pill) => {
      pill.setAttribute('aria-pressed', String(pill.dataset.shortcutFilter === activeCategory));
    });

    rows.forEach((row) => {
      const matchesCat = activeCategory === 'all' || row.dataset.category === activeCategory;
      const matchesQuery = !query || row.textContent.toLowerCase().includes(query);
      const show = matchesCat && matchesQuery;
      row.hidden = !show;
      if (show) visibleCount += 1;
    });

    if (countEl) {
      countEl.textContent = `Hiển thị ${visibleCount}/${rows.length} phím tắt`;
    }
    if (emptyRow) {
      emptyRow.hidden = visibleCount > 0;
    }
  };

  pills.forEach((pill) => {
    pill.addEventListener('click', () => {
      activeCategory = pill.dataset.shortcutFilter || 'all';
      apply();
    });
  });

  searchInput.addEventListener('input', apply);

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      activeCategory = 'all';
      searchInput.value = '';
      apply();
    });
  }

  apply();
}

async function syncLatestReleaseMeta() {
  const versionEls = document.querySelectorAll('[data-latest-version]');
  const dmgLink = document.getElementById('primaryDownloadBtn');
  const dmgNameEl = document.getElementById('latestDmgName');
  if (!versionEls.length && !dmgLink) return;

  try {
    const res = await fetch('https://api.github.com/repos/tuyennq1001/meetminder/releases/latest', {
      headers: { Accept: 'application/vnd.github+json' }
    });
    if (!res.ok) return;
    const data = await res.json();
    const tag = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
    if (!/^v\d+\.\d+\.\d+$/.test(tag)) return;

    const cleanVersion = tag.slice(1);
    versionEls.forEach((el) => {
      el.textContent = tag;
    });

    const dmgAsset = Array.isArray(data.assets)
      ? data.assets.find((asset) => typeof asset.name === 'string' && asset.name.endsWith('_aarch64.dmg'))
      : null;

    if (dmgLink && dmgAsset && dmgAsset.browser_download_url) {
      dmgLink.href = dmgAsset.browser_download_url;
    } else if (dmgLink) {
      dmgLink.href = `https://github.com/tuyennq1001/meetminder/releases/download/${tag}/Meet.Minder_${cleanVersion}_aarch64.dmg`;
    }

    if (dmgNameEl) {
      dmgNameEl.textContent = dmgAsset ? dmgAsset.name : `Meet.Minder_${cleanVersion}_aarch64.dmg`;
    }
  } catch {
    // Giữ nguyên thông tin phát hành mặc định v1.0.49 khi ngoại tuyến hoặc bị giới hạn API.
  }
}

document.addEventListener('DOMContentLoaded', () => {
  setupCopyInstall();
  setupMobileMenu();
  setupShowcase();
  setupTableFilters();
  syncLatestReleaseMeta();
});
