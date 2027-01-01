/**
 * Jewellery tag printing, shared by the Tag Printing screen (current bill) and Old Bills (re-print).
 *
 *   TagPrinter.print(tags, fnAfterPrint)
 *   tags: [{ ItemCode, ItemName, Remark, Stamp, GrossWt, LessWt, Others, HUID }]  (numbers, HUID true/false)
 *
 * Prints on the default printer (the TSC TTP-244 Pro tag printer) through a hidden iframe.
 */
sap.ui.define([], function() {
	"use strict";

	/*
	 * Tag label for the TSC TTP-244 Pro (203 dpi) with the die-cut jewellery "rat tail" tag roll, in mm.
	 * Measured from the reference photos: 95 mm long, body = 55 % of the length (53 mm) folded in the
	 * middle into two 26.5 mm halves, the tail (42 mm) is on the right when the printed text is upright.
	 *
	 *   |<--------- 26.5 --------->|<--------- 26.5 --------->|<------------ 42 (tail) ------------->|
	 *   | BACK  G.W. / L.W. /      | FRONT  item code /       |======================================
	 *   |       N.W. 22K / RS.     |        item name / remark|
	 *
	 * Folded around the item, the front half (next to the tail) shows code and name and the back half shows
	 * the weights, as on the current tags. rotate180 turns every tag around if the printer feeds the roll the
	 * other way round (text on the tail, not on the body).
	 *
	 * ONE TAG = ONE PAGE, and the page must be exactly the paper size set in the printer driver:
	 *   TSC driver > Printing Preferences > Page Setup > Stock: New...  width 95 mm, height 14 mm
	 *   (tag length x tag height; the gap between tags is found by the printer's gap sensor).
	 * Chrome prints each page onto the driver's paper. If the two differ (e.g. the default "USER 4 x 6 in"),
	 * Chrome shrinks the page onto it and turns a wide page by 90 degrees to fit a tall paper: tags come
	 * out vertical. With matching paper every page lands on the next tag of the roll, nothing is wasted.
	 */
	var LAYOUT = {
		pageWidth: 95,     // tag length across the roll = driver paper width
		tagHeight: 14,     // tag height = driver paper height
		halfWidth: 26.5,   // each half of the body; the fold is at 26.5 mm
		padLeft: 2,        // text inset from the left edge of each half
		padRight: 1,       // keep text away from the fold / tail
		fontSize: 2.2,     // mm; 4 lines = 9.7 mm, centred on the 14 mm tag
		lineHeight: 1.1,
		rotate180: false
	};

	function round(value, decimals) {
		var num = Number(value);
		if (!isFinite(num)) {
			return 0;
		}
		var factor = Math.pow(10, decimals);
		return Math.round((num + (num >= 0 ? Number.EPSILON : -Number.EPSILON)) * factor) / factor;
	}

	function fmt3(num) {
		return round(num, 3).toFixed(3);
	}

	function fmtAmount(num) {
		num = round(num, 2);
		return num % 1 === 0 ? String(num) : num.toFixed(2);
	}

	function esc(value) {
		return String(value === undefined || value === null ? "" : value)
			.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
	}

	// one tag = one page
	function tagHtml(t) {
		var gross = Number(t.GrossWt) || 0;
		var less = Number(t.LessWt) || 0;
		var others = Number(t.Others) || 0;
		var remark = String(t.Remark || "").trim();

		var front = '<div class="l1">' + esc(t.ItemCode) + "</div>" +
			'<div class="l2">' + esc(t.ItemName) + "</div>" +
			(remark ? '<div class="l3">' + esc(remark) + "</div>" : "");

		// only what was entered is printed: no L.W. line without Less, no RS./HUID line without a value;
		// the stamp (22K/20K/18K) always sits next to N.W.
		var back = "<div>G.W." + fmt3(gross) + "</div>" +
			(less > 0 ? "<div>L.W." + fmt3(less) + "</div>" : "") +
			"<div>N.W." + fmt3(gross - less) + '<span class="stamp">' + esc(t.Stamp) + "</span></div>" +
			(t.HUID ? "<div>HUID</div>" : (others > 0 ? "<div>RS." + fmtAmount(others) + "</div>" : ""));

		// back (weights) is the outer half, front (item) the half next to the tail
		return '<div class="tag"><div class="panel back">' + back +
			'</div><div class="panel front">' + front + "</div></div>";
	}

	function pageHtml(tags) {
		var L = LAYOUT;
		var css =
			// page = driver paper = one tag; no margins, so Chrome has no room for its header/footer either
			"@page{size:" + L.pageWidth + "mm " + L.tagHeight + "mm;margin:0}" +
			"html,body{margin:0;padding:0}" +
			"body{font-family:Verdana,Arial,Helvetica,sans-serif;font-weight:bold;color:#000;" +
			"-webkit-print-color-adjust:exact;print-color-adjust:exact}" +
			// a hair below the page height so rounding never adds a blank page (= a wasted tag)
			".tag{position:relative;overflow:hidden;width:" + L.pageWidth + "mm;height:" + round(L.tagHeight - 0.2, 2) + "mm;" +
			"page-break-after:always;break-after:page" + (L.rotate180 ? ";transform:rotate(180deg)" : "") + "}" +
			".tag:last-child{page-break-after:auto;break-after:auto}" +
			// each half: text block centred vertically, left aligned
			".panel{position:absolute;top:0;height:" + L.tagHeight + "mm;width:" + (L.halfWidth - L.padLeft - L.padRight) + "mm;" +
			"display:flex;flex-direction:column;justify-content:center;overflow:hidden;" +
			"font-size:" + L.fontSize + "mm;line-height:" + L.lineHeight + ";white-space:nowrap}" +
			".back{left:" + L.padLeft + "mm}.front{left:" + (L.halfWidth + L.padLeft) + "mm}" +
			".panel div{overflow:hidden}" +
			// item code and name larger than the weights, as on the current tags
			".front .l1{font-size:" + (L.fontSize * 1.55) + "mm}" +
			// a long item name wraps to a second line instead of being cut
			".front .l2{font-size:" + (L.fontSize * 1.3) + "mm;white-space:normal;word-break:break-word;" +
			"max-height:" + (L.fontSize * 1.3 * L.lineHeight * 2) + "mm}" +
			// remark: smaller and not bold, one line under the item name (left out when blank)
			".front .l3{font-size:" + (L.fontSize * 0.8) + "mm;font-weight:normal;margin-top:0.3mm}" +
			".stamp{margin-left:1.5mm}";

		// the title is empty so nothing readable ends up in a header if headers/footers are switched on
		return "<!doctype html><html><head><meta charset='utf-8'><title> </title><style>" + css +
			"</style></head><body>" + tags.map(tagHtml).join("") + "</body></html>";
	}

	return {
		LAYOUT: LAYOUT,

		pageHtml: pageHtml,

		print: function(tags, fnAfterPrint) {
			if (!tags || !tags.length) {
				return;
			}
			var old = document.getElementById("tpPrintFrame");
			if (old) {
				old.parentNode.removeChild(old);
			}
			var frame = document.createElement("iframe");
			frame.id = "tpPrintFrame";
			frame.setAttribute("aria-hidden", "true");
			frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
			document.body.appendChild(frame);

			var doc = frame.contentWindow.document;
			doc.open();
			doc.write(pageHtml(tags));
			doc.close();

			setTimeout(function() {
				frame.contentWindow.focus();
				frame.contentWindow.print();
				if (fnAfterPrint) {
					fnAfterPrint();
				}
			}, 250);
		}
	};
});
