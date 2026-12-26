/**
 * DS UI helpers — pattern mượn từ lucianLabs, viết bằng token/JS của Beer.
 * - Nút [data-copy="..."] hoặc [data-copy-target="inputId"]: sao chép 1 chạm,
 *   đổi nhãn thành công rồi tự trả lại; lỗi clipboard thì bôi chọn để copy tay.
 * - Ô [data-ds-search]: tự hiện/ẩn nút xoá (.ds-search__clear) khi có chữ.
 * Không đổi logic nghiệp vụ của từng trang.
 */
(function () {
  'use strict';

  function notify(msg, type) {
    if (typeof window.showToast === 'function') { window.showToast(msg, type || 'success'); return; }
    if (window.__toast && window.__toast.success) { window.__toast.success(msg); return; }
    if (typeof window.toastSuccess === 'function') { window.toastSuccess(msg); }
  }

  function fallbackCopy(text, sourceEl) {
    // Bôi chọn khối nguồn để người dùng Ctrl+C tay (http / clipboard bị chặn).
    var range = null;
    if (sourceEl && sourceEl.isContentEditable !== undefined && sourceEl.tagName !== 'INPUT' && sourceEl.tagName !== 'TEXTAREA') {
      range = document.createRange();
      range.selectNodeContents(sourceEl);
    } else if (sourceEl && sourceEl.select) {
      sourceEl.focus();
      sourceEl.select();
      return true;
    }
    if (range) {
      var sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    }
    return false;
  }

  function copyText(text, btn, doneLabel) {
    var original = btn ? btn.innerHTML : '';
    function onDone() {
      if (!btn) return;
      btn.disabled = true;
      btn.classList.add('is-done');
      btn.textContent = doneLabel || 'Đã sao chép';
      setTimeout(function () {
        btn.innerHTML = original;
        btn.classList.remove('is-done');
        btn.disabled = false;
      }, 1800);
    }
    function onFail(sourceEl) {
      if (sourceEl && fallbackCopy(text, sourceEl)) {
        if (btn) { btn.textContent = 'Đã bôi chọn — nhấn Ctrl+C'; }
        notify('Không sao chép tự được, hãy nhấn Ctrl+C', 'warning');
        return;
      }
      notify('Không sao chép được, hãy copy thủ công', 'error');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(function () {
        var t = document.createElement('textarea');
        t.value = text;
        t.style.position = 'fixed';
        t.style.opacity = '0';
        document.body.appendChild(t);
        var ok = fallbackCopy(text, t);
        t.remove();
        if (ok) onDone(); else onFail(null);
      });
    } else {
      var t2 = document.createElement('textarea');
      t2.value = text;
      t2.style.position = 'fixed';
      t2.style.opacity = '0';
      document.body.appendChild(t2);
      var ok2 = fallbackCopy(text, t2);
      t2.remove();
      if (ok2) onDone(); else onFail(null);
    }
  }
  window.dsCopyText = copyText;

  function bindCopyButtons(root) {
    (root || document).querySelectorAll('[data-copy], [data-copy-target]').forEach(function (btn) {
      if (btn.dataset.dsCopyBound) return;
      btn.dataset.dsCopyBound = '1';
      btn.addEventListener('click', function () {
        var text = '';
        var sourceEl = null;
        if (btn.hasAttribute('data-copy')) {
          text = btn.getAttribute('data-copy') || '';
          sourceEl = btn.closest('.ds-copy-block, .inst-card, li, div');
        } else {
          var input = document.getElementById(btn.getAttribute('data-copy-target'));
          if (!input) return;
          text = input.value || '';
          sourceEl = input;
        }
        if (!text) { notify('Chưa có nội dung để sao chép', 'warning'); return; }
        copyText(text, btn, 'Đã sao chép');
      });
    });
  }

  function syncSearchClear(input) {
    var wrap = input.closest('.ds-search, .cust-search, .device-search-wrap');
    if (!wrap) return;
    var clear = wrap.querySelector('.ds-search__clear');
    if (clear) clear.hidden = !input.value;
  }

  function bindSearches(root) {
    (root || document).querySelectorAll('[data-ds-search]').forEach(function (wrap) {
      var input = wrap.querySelector('input');
      if (!input || wrap.dataset.dsSearchBound) return;
      wrap.dataset.dsSearchBound = '1';
      syncSearchClear(input);
      input.addEventListener('input', function () { syncSearchClear(input); });
      var clear = wrap.querySelector('.ds-search__clear');
      if (clear) {
        clear.addEventListener('click', function () {
          input.value = '';
          syncSearchClear(input);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.focus();
        });
      }
    });
  }

  window.DSUI = {
    bindCopyButtons: bindCopyButtons,
    bindSearches: bindSearches,
    syncSearchClear: syncSearchClear,
    syncChips: function (container) {
      (container || document).querySelectorAll('.ds-chip, .bn-chip, .app-filter-btn, .dbt-chip').forEach(function (btn) {
        var active = btn.classList.contains('active') || btn.classList.contains('bn-chip--active') || btn.classList.contains('ds-chip--active');
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }
  };

  function init() {
    bindCopyButtons(document);
    bindSearches(document);
    DSUI.syncChips(document);
    // Nội dung render động (debts, qr-settings...): gắn lại khi DOM thay đổi.
    if (window.MutationObserver) {
      var mo = new MutationObserver(function () {
        bindCopyButtons(document);
        bindSearches(document);
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
