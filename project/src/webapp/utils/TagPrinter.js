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
	 * All tags of a print go on ONE page, one under the other exactly like on the roll: tag i starts at
	 * i x (tagHeight + gap). The printer prints the page in one go over consecutive tags, so no tag is wasted
	 * and no page break feeds an extra label. If the print creeps downwards over many tags, tune gap.
	 */
	var LAYOUT = {
		pageWidth: 95,     // label length across the roll
		tagHeight: 14,     // height of one tag
		gap: 1,            // die-cut gap between two tags on the roll (pitch = 15 mm)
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

	// one tag; top = its position on the roll in mm
	function tagHtml(t, top) {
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
		return '<div class="tag" style="top:' + top + 'mm"><div class="panel back">' + back +
			'</div><div class="panel front">' + front + "</div></div>";
	}

	function pageHtml(tags) {
		var L = LAYOUT;
		var pitch = L.tagHeight + L.gap;
		// one page for all tags, ending right after the last tag (no blank tag fed at the end)
		var pageH = round(tags.length * pitch - L.gap, 2);
		var css =
			"@page{size:" + L.pageWidth + "mm " + pageH + "mm;margin:0}" +
			"html,body{margin:0;padding:0}" +
			"body{font-family:Verdana,Arial,Helvetica,sans-serif;font-weight:bold;color:#000;" +
			"-webkit-print-color-adjust:exact;print-color-adjust:exact}" +
			// the sheet is a hair shorter than the page so rounding never spills onto a second page
			".sheet{position:relative;width:" + L.pageWidth + "mm;height:" + round(pageH - 0.3, 2) + "mm;overflow:hidden}" +
			".tag{position:absolute;left:0;overflow:hidden;width:" + L.pageWidth + "mm;height:" + L.tagHeight + "mm" +
			(L.rotate180 ? ";transform:rotate(180deg)" : "") + "}" +
			// each half: text block centred vertically, left aligned
			".panel{position:absolute;top:0;height:" + L.tagHeight + "mm;width:" + (L.halfWidth - L.padLeft - L.padRight) + "mm;" +
			"display:flex;flex-direction:column;justify-content:center;overflow:hidden;" +
			"font-size:" + L.fontSize + "mm;line-height:" + L.lineHeight + ";white-space:nowrap}" +
			".back{left:" + L.padLeft + "mm}.front{left:" + (L.halfWidth + L.padLeft) + "mm}" +
			".panel div{overflow:hidden}" +
			".front .l1{font-size:" + (L.fontSize * 1.35) + "mm}" +
			// a long item name wraps to a second line instead of being cut
			".front .l2{font-size:" + (L.fontSize * 1.15) + "mm;white-space:normal;word-break:break-word;" +
			"max-height:" + (L.fontSize * 1.15 * L.lineHeight * 2) + "mm}" +
			// remark: smaller and not bold, one line under the item name (left out when blank)
			".front .l3{font-size:" + (L.fontSize * 0.8) + "mm;font-weight:normal;margin-top:0.3mm}" +
			".stamp{margin-left:1.5mm}";

		// tag i sits exactly on the i-th label of the roll
		var body = tags.map(function(t, i) {
			return tagHtml(t, round(i * pitch, 2));
		}).join("");
		return "<!doctype html><html><head><meta charset='utf-8'><title>Tags</title><style>" + css +
			"</style></head><body><div class=\"sheet\">" + body + "</div></body></html>";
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
