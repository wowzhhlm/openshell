/* ============================================================
   form-init.js — 动态填充厂商下拉 / 交换机层级 / 功能勾选框
   由原 index.html 尾部内联脚本外移而来，以配合严格 CSP（禁止 inline script）。
   依赖 data.js 中的 VendorList / SwitchLayerOptions / FeatureList。
   ============================================================ */
(function() {
  var vendorSel = document.getElementById('cfg-vendor');
  if (vendorSel && typeof VendorList !== 'undefined') {
    VendorList.forEach(function(v) {
      var opt = document.createElement('option');
      opt.value = v.slug;
      opt.textContent = v.label;
      vendorSel.appendChild(opt);
    });
  }
  var layerSel = document.getElementById('cfg-switch-layer');
  if (layerSel && typeof SwitchLayerOptions !== 'undefined') {
    SwitchLayerOptions.forEach(function(sl) {
      var opt = document.createElement('option');
      opt.value = sl.slug;
      opt.textContent = sl.label;
      layerSel.appendChild(opt);
    });
  }
  var featContainer = document.getElementById('feature-checkboxes');
  if (featContainer && typeof FeatureList !== 'undefined') {
    FeatureList.forEach(function(f) {
      var label = document.createElement('label');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = 'feat-' + f.slug;
      label.appendChild(cb);
      label.appendChild(document.createTextNode(' ' + f.label));
      featContainer.appendChild(label);
    });
  }
})();
