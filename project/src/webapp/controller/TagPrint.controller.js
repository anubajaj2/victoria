/**
 * Tag Printing screen.
 *
 * One open bill (Date + Bill No) with a spreadsheet-like HTML grid of items:
 * Item (Product) | Remark | Stamp | Gr Wt | Less | Net Wt (= Gr Wt - Less) | S/Others (Rs. amount or HUID)
 *
 * - Every change is saved automatically to TagBillItem (current bill), see common/models/TagBillItem.js
 * - Print : validates rows (red cells) and prints one two-sided tag per item on the default (tag) printer
 * - Clear : after confirmation moves the bill to TagBillHistory and opens the next bill number
 * - Gr Wt accepts the weighing machine output typed into the focused cell
 *   (e.g. "ST,+00017.01  g" -> 17.010): prefixes, leading zeros and the unit are dropped.
 */
sap.ui.define([
	"victoria/controller/BaseController",
	"sap/ui/model/json/JSONModel",
	"sap/m/MessageBox",
	"sap/m/MessageToast",
	"sap/m/InstanceManager",
	"sap/ui/core/format/DateFormat",
	"victoria/utils/TagPrinter"
], function(BaseController, JSONModel, MessageBox, MessageToast, InstanceManager, DateFormat, TagPrinter) {
	"use strict";

	var STAMPS = ["22K", "20K", "18K"];
	// editable columns in keyboard order
	var COLS = ["item", "remark", "stamp", "gross", "less", "others"];
	var SAVE_DELAY = 700;
	// the grid is pre-filled with this many rows; only filled rows are saved, printed and cleared
	var MIN_ROWS = 100;

	// tag layout and printing: victoria/utils/TagPrinter.js (shared with Old Bills)

	var oDateKeyFormat = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });

	function todayKey() {
		return oDateKeyFormat.format(new Date());
	}

	function round(value, decimals) {
		var num = Number(value);
		if (!isFinite(num)) {
			return 0;
		}
		var factor = Math.pow(10, decimals);
		return Math.round((num + (num >= 0 ? Number.EPSILON : -Number.EPSILON)) * factor) / factor;
	}

	/**
	 * Number from typed text or weighing machine output.
	 * "ST,+00017.01  g" -> 17.01, "0012.5" -> 12.5, "" -> 0.
	 * The last number wins, so a second reading typed after an old one replaces it.
	 */
	function parseNumber(text) {
		var tokens = String(text === undefined || text === null ? "" : text).match(/[-+]?\d*\.?\d+/g);
		if (!tokens) {
			return 0;
		}
		var num = parseFloat(tokens[tokens.length - 1]);
		return isFinite(num) ? num : 0;
	}

	function fmt3(num) {
		return round(num, 3).toFixed(3);
	}

	// HUID with an optional number after #: HUID, HUID#1234, HUID#AB12CD (up to 8 letters/digits)
	var HUID_MAX_NO = 8;
	var HUID_RE = new RegExp("^HUID(#[A-Z0-9]{1," + HUID_MAX_NO + "})?$");

	/**
	 * S/Others cell: an amount in Rs., or HUID (optionally HUID#number) for a hallmarked item.
	 * Only a pure number is an amount and counts in the Rs. total; a HUID is printed on the tag instead of RS.
	 * -> { amount, huid ("" or the HUID text in caps), empty, valid }
	 */
	function parseOthers(text) {
		var t = String(text === undefined || text === null ? "" : text).trim().toUpperCase();
		if (!t) {
			return { amount: 0, huid: "", empty: true, valid: true };
		}
		if (/^[A-Z#]/.test(t)) {
			t = t.replace(/\s+/g, "").replace(/#$/, ""); // "HUID#" without a number is just HUID
			var ok = HUID_RE.test(t);
			return { amount: 0, huid: ok ? t : "", empty: false, valid: ok };
		}
		var isAmount = /^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(t);
		return { amount: isAmount ? parseFloat(t) : 0, huid: "", empty: false, valid: isAmount };
	}

	/**
	 * Typing filter for S/Others.
	 * Starts with a digit or dot: an amount, digits with one dot and 2 decimals.
	 * Starts with a letter: H-U-I-D, then # and up to 8 letters/digits (the # is added when a digit follows HUID).
	 */
	function cleanOthers(text) {
		var t = String(text || "").toUpperCase().replace(/[^A-Z0-9.#]/g, "");
		if (/^[A-Z#]/.test(t)) {
			var out = "";
			for (var i = 0; i < t.length; i++) {
				var ch = t.charAt(i);
				if (out.length < 4) {
					if (ch === "HUID".charAt(out.length)) {
						out += ch;
					}
				} else if (out.length === 4) {
					if (ch === "#") {
						out += ch;
					} else if (/[A-Z0-9]/.test(ch)) {
						out += "#" + ch;
					}
				} else if (/[A-Z0-9]/.test(ch) && out.length < 5 + HUID_MAX_NO) {
					out += ch;
				}
			}
			return out;
		}
		var parts = t.replace(/#/g, "").split(".");
		return parts.length > 1 ? parts[0] + "." + parts.slice(1).join("").slice(0, 2) : parts[0];
	}

	// HUID as saved: "" / "HUID" / "HUID#1234"; older lines saved it as true
	function huidText(value) {
		return value === true ? "HUID" : (typeof value === "string" ? value : "");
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

	function karatToStamp(karat) {
		var m = /^\s*(22|20|18)/.exec(String(karat || ""));
		return m ? m[1] + "K" : "";
	}

	return BaseController.extend("victoria.controller.TagPrint", {

		onInit: function() {
			// BaseController.onInit is not called: it loads master data this screen does not need
			// BillNoDate: the date the shown BillNo was issued for (bill numbers restart every day)
			this.oModel = new JSONModel({ BillDate: todayKey(), BillNo: "", BillNoDate: todayKey(), SaveState: "" });
			this.getView().setModel(this.oModel, "tagBill");

			this._rows = [];
			this._products = [];
			this._dirty = false;
			this._saveTimer = null;
			this._savePromise = Promise.resolve();

			this._gridId = this.createId("tagGrid");
			this._listId = this.createId("tagMatList");
			this.byId("idTagGridHost").setContent('<div id="' + this._gridId + '" class="tpGridWrap"></div>');

			this._fnDocKeyDown = this._onDocumentKeyDown.bind(this);
			document.addEventListener("keydown", this._fnDocKeyDown, true);
			// back from the print dialog or another window: cursor back into the grid
			this._fnWinFocus = function() {
				setTimeout(this._restoreFocus.bind(this), 0);
			}.bind(this);
			window.addEventListener("focus", this._fnWinFocus);

			this.getRouter().getRoute("TagPrint").attachMatched(this._onRouteMatched, this);
		},

		onExit: function() {
			document.removeEventListener("keydown", this._fnDocKeyDown, true);
			window.removeEventListener("focus", this._fnWinFocus);
			clearTimeout(this._saveTimer);
		},

		/* =========================================================== */
		/* loading                                                     */
		/* =========================================================== */

		_onRouteMatched: function() {
			var that = this;
			this.getOwnerComponent().hideMasterForBiller();
			var oLocal = this.getModel("local");
			var currentUser = oLocal.getProperty("/CurrentUser");
			var appUsers = oLocal.getProperty("/AppUsers") || {};
			if (appUsers[currentUser]) {
				this.byId("idTagUser").setText("Hey " + appUsers[currentUser].UserName);
			}

			this.getView().setBusy(true);
			this._flushSave().then(function() {
				return Promise.all([that._loadProducts(), that._loadBill(todayKey())]);
			}).then(function(res) {
				that._applyBill(res[1]);
				that.getView().setBusy(false);
				that._focusCell(that._nextBlankRow(), "item");
			}).catch(function(err) {
				that.getView().setBusy(false);
				that._showError(err);
			});
		},

		_loadProducts: function() {
			var that = this;
			return this.ODataHelper.callOData(this.getOwnerComponent().getModel(), "/Products", "GET", {}, {}, this)
				.then(function(oData) {
					that._products = oData.results || [];
					that._byId = {};
					that._byCode = {};
					that._byLabel = {};
					that._byName = {};
					that._products.forEach(function(p) {
						var label = that._productLabel(p).toUpperCase();
						that._byId[p.id] = p;
						that._byLabel[label] = p;
						that._byCode[String(p.ProductCode || "").trim().toUpperCase()] = p;
						var name = String(p.ProductName || "").trim().toUpperCase();
						// a name shared by several products cannot identify one
						that._byName[name] = that._byName.hasOwnProperty(name) ? null : p;
					});
					that._renderDatalist();
				});
		},

		_productLabel: function(p) {
			return (p.ProductCode || "") + " - " + (p.ProductName || "");
		},

		_resolveProduct: function(text) {
			var t = String(text || "").trim().toUpperCase();
			if (!t || !this._byLabel) {
				return null;
			}
			if (this._byLabel[t]) {
				return this._byLabel[t];
			}
			var code = t.split(" - ")[0].trim();
			return this._byCode[code] || this._byName[t] || null;
		},

		// open bill, or the empty bill with the next number of that date
		_loadBill: function(date) {
			return this._api("GET", "currentBill?date=" + encodeURIComponent(date));
		},

		_applyBill: function(bill) {
			var that = this;
			this.oModel.setProperty("/BillNo", bill.BillNo);
			this.oModel.setProperty("/BillDate", bill.BillDate || todayKey());
			this.oModel.setProperty("/BillNoDate", bill.BillDate || todayKey());
			this.oModel.setProperty("/SaveState", "");
			this._rows = (bill.items || []).map(function(it) {
				var prod = that._byId && that._byId[it.Material];
				return {
					Material: it.Material || "",
					ItemText: prod ? that._productLabel(prod) : (it.ItemCode ? it.ItemCode + " - " + it.ItemName : ""),
					ItemCode: prod ? prod.ProductCode : it.ItemCode,
					ItemName: prod ? prod.ProductName : it.ItemName,
					Remark: it.Remark || "",
					Stamp: it.Stamp || "22K",
					stampTouched: true,
					selected: false,
					GrossTxt: it.GrossWt ? fmt3(it.GrossWt) : "",
					LessTxt: it.LessWt ? fmt3(it.LessWt) : "",
					OthersTxt: huidText(it.HUID) || (it.Others ? fmtAmount(it.Others) : ""),
					err: {}
				};
			});
			this._padRows();
			this._dirty = false;
			this._renderRows();
		},

		// at least MIN_ROWS rows, the last one always blank
		_padRows: function() {
			while (this._rows.length < MIN_ROWS || !this._isEmpty(this._rows[this._rows.length - 1])) {
				this._rows.push(this._newRow());
			}
		},

		// first blank row after the last filled one: where the next item goes
		_nextBlankRow: function() {
			for (var i = this._rows.length - 1; i > 0; i--) {
				if (!this._isEmpty(this._rows[i - 1])) {
					return i;
				}
			}
			return 0;
		},

		// When the last row gets filled one more blank row is added, so the grid never runs out
		// (Enter, Tab, mouse or the weighing machine)
		_ensureTrailingRow: function() {
			var last = this._rows[this._rows.length - 1];
			if (last && this._isEmpty(last)) {
				return;
			}
			this._rows.push(this._newRow());
			var i = this._rows.length - 1;
			if (this._gridEl) {
				// append only the new row: rebuilding the table would take the cursor out of the cell being typed in
				this._gridEl.querySelector("tbody").insertAdjacentHTML("beforeend", this._rowHtml(this._rows[i], i));
				this._refreshRow(i);
			}
		},

		_newRow: function() {
			return {
				Material: "", ItemText: "", ItemCode: "", ItemName: "", Remark: "",
				Stamp: "22K", stampTouched: false, selected: false,
				GrossTxt: "", LessTxt: "", OthersTxt: "", err: {}
			};
		},

		/* =========================================================== */
		/* grid rendering                                              */
		/* =========================================================== */

		onGridHostRendered: function() {
			var el = document.getElementById(this._gridId);
			if (!el || el === this._gridEl) {
				return;
			}
			this._gridEl = el;
			el.innerHTML =
				'<table class="tpGrid">' +
				'<colgroup><col class="tpCSel"><col class="tpCNo"><col class="tpCItem"><col class="tpCRemark"><col class="tpCStamp">' +
				'<col class="tpCNum"><col class="tpCNum"><col class="tpCNum"><col class="tpCNum"><col class="tpCDel"></colgroup>' +
				'<thead><tr><th class="tpSel"><input type="checkbox" data-selall="1" tabindex="-1" title="Select all items for printing"></th>' +
				'<th>#</th><th>Item Name</th><th>Remark</th><th>Stamp</th><th class="tpNum">Gr Wt</th>' +
				'<th class="tpNum">Less</th><th class="tpNum">Net Wt</th><th class="tpNum" title="Amount in Rs. or HUID">S/Others (Rs.) / HUID</th><th></th></tr></thead>' +
				'<tbody></tbody>' +
				'<tfoot><tr><td colspan="5" class="tpTotLbl" data-tot="count"></td>' +
				'<td class="tpNum" data-tot="gross"></td><td class="tpNum" data-tot="less"></td>' +
				'<td class="tpNum" data-tot="net"></td><td class="tpNum" data-tot="others"></td><td></td></tr></tfoot>' +
				'</table><datalist id="' + this._listId + '"></datalist>';

			el.addEventListener("input", this._onCellInput.bind(this));
			el.addEventListener("change", this._onCellChange.bind(this));
			el.addEventListener("change", this._onSelectChange.bind(this));
			el.addEventListener("keydown", this._onCellKeyDown.bind(this));
			el.addEventListener("focusin", this._onCellFocus.bind(this));
			el.addEventListener("click", this._onGridClick.bind(this));

			this._renderDatalist();
			this._renderRows();
		},

		_renderDatalist: function() {
			var list = document.getElementById(this._listId);
			if (!list) {
				return;
			}
			var that = this;
			list.innerHTML = this._products.map(function(p) {
				return '<option value="' + esc(that._productLabel(p)) + '"></option>';
			}).join("");
		},

		_rowHtml: function(r, i) {
			var stampOpts = STAMPS.map(function(s) {
				return '<option value="' + s + '"' + (s === r.Stamp ? " selected" : "") + ">" + s + "</option>";
			}).join("");
			return '<tr data-row="' + i + '">' +
				// tick box: which tags Print prints (enabled once the row has an item)
				'<td class="tpSel"><label><input type="checkbox" data-sel="' + i + '" tabindex="-1"' +
				(r.selected ? " checked" : "") + ' title="Print this tag"></label></td>' +
				'<td class="tpNo">' + (i + 1) + "</td>" +
				'<td><input data-col="item" list="' + this._listId + '" autocomplete="off" spellcheck="false" value="' + esc(r.ItemText) + '"></td>' +
				'<td><input data-col="remark" maxlength="60" autocomplete="off" value="' + esc(r.Remark) + '"></td>' +
				'<td><select data-col="stamp">' + stampOpts + "</select></td>" +
				'<td><input data-col="gross" class="tpNum" inputmode="decimal" autocomplete="off" value="' + esc(r.GrossTxt) + '"></td>' +
				'<td><input data-col="less" class="tpNum" inputmode="decimal" autocomplete="off" value="' + esc(r.LessTxt) + '"></td>' +
				'<td class="tpNum tpNet" data-net="' + i + '"></td>' +
				'<td><input data-col="others" class="tpNum tpOthers" maxlength="13" autocomplete="off" spellcheck="false" ' +
				'placeholder="Rs. / HUID" value="' + esc(r.OthersTxt) + '"></td>' +
				'<td><button type="button" class="tpDel" tabindex="-1" title="Delete row (Ctrl+Del)">&#x2715;</button></td>' +
				"</tr>";
		},

		_renderRows: function() {
			if (!this._gridEl) {
				return;
			}
			this._gridEl.querySelector("tbody").innerHTML = this._rows.map(this._rowHtml.bind(this)).join("");
			for (var i = 0; i < this._rows.length; i++) {
				this._refreshRow(i);
			}
			this._updateTotals();
		},

		_cell: function(rowIdx, col) {
			return this._gridEl && this._gridEl.querySelector('tr[data-row="' + rowIdx + '"] [data-col="' + col + '"]');
		},

		_focusCell: function(rowIdx, col) {
			var el = this._cell(rowIdx, col);
			if (el) {
				el.focus();
				if (el.select) {
					el.select();
				}
			}
		},

		// Net Wt cell and red error marks of one row
		_refreshRow: function(i) {
			var r = this._rows[i];
			var netCell = this._gridEl.querySelector('[data-net="' + i + '"]');
			if (netCell) {
				var gross = parseNumber(r.GrossTxt);
				var less = parseNumber(r.LessTxt);
				netCell.textContent = (r.GrossTxt || r.LessTxt) ? fmt3(gross - less) : "";
				netCell.classList.toggle("tpErrCell", !!r.err.less && gross - less < 0);
			}
			var that = this;
			COLS.forEach(function(col) {
				var el = that._cell(i, col);
				if (el) {
					el.parentNode.classList.toggle("tpErrCell", !!r.err[col]);
				}
			});
			// a row without an item is not a tag: it cannot be ticked
			var hasItem = this._hasItem(r);
			if (!hasItem) {
				r.selected = false;
			}
			var box = this._gridEl.querySelector('[data-sel="' + i + '"]');
			if (box) {
				box.disabled = !hasItem;
				box.checked = !!r.selected;
				box.closest("tr").classList.toggle("tpSelected", !!r.selected);
			}
		},

		_isEmpty: function(r) {
			return !r.Material && !String(r.ItemText).trim() && !String(r.Remark).trim() &&
				!parseNumber(r.GrossTxt) && !parseNumber(r.LessTxt) && !String(r.OthersTxt).trim();
		},

		// rows with anything typed: saved as draft so nothing typed is lost
		_filledRows: function() {
			var that = this;
			return this._rows.filter(function(r) { return !that._isEmpty(r); });
		},

		// a row is a tag once an item is entered; only these are counted, checked, printed and cleared
		_hasItem: function(r) {
			return !!r.Material || !!String(r.ItemText).trim();
		},

		_itemRows: function() {
			return this._rows.filter(this._hasItem.bind(this));
		},

		_updateTotals: function() {
			if (!this._gridEl) {
				return;
			}
			var tot = { gross: 0, less: 0, others: 0 };
			var rows = this._itemRows();
			rows.forEach(function(r) {
				tot.gross += parseNumber(r.GrossTxt);
				tot.less += parseNumber(r.LessTxt);
				tot.others += parseOthers(r.OthersTxt).amount; // a HUID is not an amount
			});
			var set = function(key, text) {
				this._gridEl.querySelector('[data-tot="' + key + '"]').textContent = text;
			}.bind(this);
			var selected = rows.filter(function(r) { return r.selected; }).length;
			set("count", "Total (" + rows.length + " item" + (rows.length === 1 ? "" : "s") +
				(rows.length ? ", " + selected + " selected to print" : "") + ")");
			var all = this._gridEl.querySelector("[data-selall]");
			if (all) {
				all.checked = rows.length > 0 && selected === rows.length;
				all.indeterminate = selected > 0 && selected < rows.length;
				all.disabled = !rows.length;
			}
			set("gross", fmt3(tot.gross));
			set("less", fmt3(tot.less));
			set("net", fmt3(tot.gross - tot.less));
			set("others", fmtAmount(tot.others));
		},

		/* =========================================================== */
		/* cell events                                                 */
		/* =========================================================== */

		_eventTarget: function(oEvent) {
			var el = oEvent.target;
			var col = el.getAttribute && el.getAttribute("data-col");
			if (!col) {
				return null;
			}
			var tr = el.closest("tr");
			return { el: el, col: col, row: parseInt(tr.getAttribute("data-row"), 10) };
		},

		_readCell: function(t) {
			var r = this._rows[t.row];
			switch (t.col) {
				case "item":
					r.ItemText = t.el.value;
					var prod = this._resolveProduct(t.el.value);
					r.Material = prod ? prod.id : "";
					r.ItemCode = prod ? prod.ProductCode : "";
					r.ItemName = prod ? prod.ProductName : "";
					break;
				case "remark":
					r.Remark = t.el.value;
					break;
				case "stamp":
					r.Stamp = t.el.value;
					r.stampTouched = true;
					break;
				case "gross":
					r.GrossTxt = t.el.value;
					break;
				case "less":
					r.LessTxt = t.el.value;
					break;
				case "others":
					r.OthersTxt = t.el.value;
					break;
			}
			// the user is fixing this cell; Less errors depend on Gr Wt too
			delete r.err[t.col];
			if (t.col === "gross") {
				delete r.err.less;
			}
			return r;
		},

		// live: every keystroke (and every character from the weighing machine)
		_onCellInput: function(oEvent) {
			var t = this._eventTarget(oEvent);
			if (!t) {
				return;
			}
			if (t.col === "others") {
				var clean = cleanOthers(t.el.value);
				// typing H (small or caps) fills in "HUID#" with the cursor after #, ready for the HUID number;
				// only while typing, so Backspace can still remove it
				var typing = !oEvent.inputType || oEvent.inputType.indexOf("insert") === 0;
				if (typing && clean && clean.length < 5 && "HUID#".indexOf(clean) === 0) {
					clean = "HUID#";
				}
				if (clean !== t.el.value) {
					t.el.value = clean;
					t.el.setSelectionRange(clean.length, clean.length);
				}
			}
			this._readCell(t);
			this._refreshRow(t.row);
			this._ensureTrailingRow();
			this._updateTotals();
			this._scheduleSave();
		},

		// committed value: normalise the text
		_onCellChange: function(oEvent) {
			var t = this._eventTarget(oEvent);
			if (!t) {
				return;
			}
			var r = this._readCell(t);
			if (t.col === "item") {
				var prod = this._resolveProduct(t.el.value);
				if (prod) {
					r.ItemText = t.el.value = this._productLabel(prod);
					var stamp = karatToStamp(prod.Karat);
					if (stamp && !r.stampTouched) {
						r.Stamp = stamp;
						this._cell(t.row, "stamp").value = stamp;
					}
				} else if (String(t.el.value).trim()) {
					r.err.item = true; // unknown material
				}
			} else if (t.col === "gross" || t.col === "less") {
				var txt = String(t.el.value).trim();
				var val = txt ? fmt3(parseNumber(txt)) : "";
				t.el.value = val;
				r[t.col === "gross" ? "GrossTxt" : "LessTxt"] = val;
			} else if (t.col === "others") {
				var oth = parseOthers(cleanOthers(t.el.value));
				// amount as number, HUID in caps (HUID# without a number becomes HUID);
				// an unfinished entry (e.g. "HU") stays as typed and is marked red
				r.OthersTxt = t.el.value = oth.empty ? "" : (oth.huid || (oth.valid ? fmtAmount(oth.amount) : cleanOthers(t.el.value)));
				if (!oth.valid) {
					r.err.others = true;
				}
			}
			this._refreshRow(t.row);
			this._ensureTrailingRow();
			this._updateTotals();
			this._scheduleSave();
		},

		// select the content so a new weighing machine reading replaces the old value
		_onCellFocus: function(oEvent) {
			var t = this._eventTarget(oEvent);
			if (!t) {
				return;
			}
			this._lastCell = { row: t.row, col: t.col };
			if (t.el.select) {
				t.el.select();
				// a mouse click would drop the selection on mouseup, so select once more after it
				setTimeout(function() {
					if (document.activeElement === t.el) {
						t.el.select();
					}
				}, 0);
			}
		},

		_isScreenActive: function() {
			var dom = this.getView().getDomRef();
			return !!dom && dom.offsetParent !== null && !this.getView().getBusy() &&
				!InstanceManager.hasOpenDialog() && !InstanceManager.hasOpenPopover();
		},

		// fields and controls that handle keys themselves (a focused Print button must still react to Enter)
		_handlesKeys: function(el) {
			if (!el || el === document.body) {
				return false;
			}
			if (/^(INPUT|SELECT|TEXTAREA|BUTTON|A)$/.test(el.tagName) || el.isContentEditable) {
				return true;
			}
			var role = el.getAttribute && el.getAttribute("role");
			return /^(button|link|checkbox|radio|option|menuitem|tab|combobox|listbox|textbox)$/.test(role || "");
		},

		// Put the cursor back into the grid: last used cell, or Item of the last row
		_restoreFocus: function() {
			if (!this._gridEl || !this._isScreenActive() || this._handlesKeys(document.activeElement)) {
				return false;
			}
			var last = this._lastCell;
			if (last && last.row < this._rows.length) {
				this._focusCell(last.row, last.col);
			} else {
				this._focusCell(this._nextBlankRow(), "item");
			}
			return true;
		},

		// tick box of a row, or "select all" in the header
		_onSelectChange: function(oEvent) {
			var el = oEvent.target;
			if (el.hasAttribute("data-selall")) {
				var check = el.checked;
				var that = this;
				this._rows.forEach(function(r, i) {
					if (that._hasItem(r)) {
						r.selected = check;
						that._refreshRow(i);
					}
				});
			} else if (el.hasAttribute("data-sel")) {
				var i = parseInt(el.getAttribute("data-sel"), 10);
				this._rows[i].selected = el.checked && this._hasItem(this._rows[i]);
				this._refreshRow(i);
			} else {
				return;
			}
			this._updateTotals();
		},

		// tags Print prints: rows with an item that are ticked
		_selectedRows: function() {
			var that = this;
			return this._rows.filter(function(r) { return r.selected && that._hasItem(r); });
		},

		_onGridClick: function(oEvent) {
			var btn = oEvent.target.closest && oEvent.target.closest(".tpDel");
			if (btn) {
				this._deleteRow(parseInt(btn.closest("tr").getAttribute("data-row"), 10));
			}
		},

		_onCellKeyDown: function(oEvent) {
			var t = this._eventTarget(oEvent);
			if (!t) {
				return;
			}
			var colIdx = COLS.indexOf(t.col);
			var that = this;

			if (oEvent.key === "Enter") {
				oEvent.preventDefault();
				var back = oEvent.shiftKey;
				// let a datalist pick land in the input before leaving the cell
				setTimeout(function() {
					if (back) {
						that._movePrev(t.row, colIdx);
					} else {
						that._moveNext(t.row, colIdx);
					}
				}, 0);
			} else if (oEvent.key === "Delete" && oEvent.ctrlKey) {
				oEvent.preventDefault();
				this._deleteRow(t.row);
			} else if ((oEvent.key === "ArrowDown" || oEvent.key === "ArrowUp") &&
				t.col !== "item" && t.col !== "stamp" && !oEvent.altKey) {
				// item (suggestions) and stamp (options) keep their own arrow keys
				oEvent.preventDefault();
				var target = t.row + (oEvent.key === "ArrowDown" ? 1 : -1);
				if (target >= 0 && target < this._rows.length) {
					this._focusCell(target, t.col);
				}
			}
		},

		_moveNext: function(row, colIdx) {
			if (colIdx < COLS.length - 1) {
				return this._focusCell(row, COLS[colIdx + 1]);
			}
			this._ensureTrailingRow();
			// last cell of a row: Item of the next row (the blank row at the end at the latest)
			this._focusCell(Math.min(row + 1, this._rows.length - 1), COLS[0]);
		},

		_movePrev: function(row, colIdx) {
			if (colIdx > 0) {
				this._focusCell(row, COLS[colIdx - 1]);
			} else if (row > 0) {
				this._focusCell(row - 1, COLS[COLS.length - 1]);
			}
		},

		_deleteRow: function(i) {
			// nothing to delete in a blank row
			if (this._isEmpty(this._rows[i])) {
				return this._focusCell(i, "item");
			}
			this._rows.splice(i, 1);
			this._padRows();
			this._renderRows();
			this._focusCell(Math.min(i, this._rows.length - 1), "item");
			this._scheduleSave();
		},

		// Ctrl+P prints tags instead of the browser page while this screen is shown.
		// Any other key typed while no field has focus (e.g. the weighing machine output after a click on an
		// empty area) goes into the last used grid cell: moving the focus in keydown makes the browser
		// insert the character there.
		_onDocumentKeyDown: function(oEvent) {
			if (!(oEvent.ctrlKey && (oEvent.key === "p" || oEvent.key === "P"))) {
				if (!oEvent.ctrlKey && !oEvent.altKey && !oEvent.metaKey && (oEvent.key.length === 1 || oEvent.key === "Enter")) {
					this._restoreFocus();
				}
				return;
			}
			var dom = this.getView().getDomRef();
			if (dom && dom.offsetParent !== null && !this.getView().getBusy()) {
				oEvent.preventDefault();
				oEvent.stopPropagation();
				this.onPrint();
			}
		},

		onOpenOldBills: function() {
			var that = this;
			// keep what was typed, then open the old bills search
			this._flushSave().catch(function(err) {
				that._showError(err);
			});
			this.getRouter().navTo("TagBillSearch");
		},

		// bill numbers restart every day, so a new date means a new bill number
		onBillDateChange: function(oEvent) {
			var that = this;
			if (!oEvent.getParameter("valid") || !this.oModel.getProperty("/BillDate")) {
				this.oModel.setProperty("/BillDate", todayKey());
			}
			if (this._filledRows().length) {
				// the server renumbers the open bill on save
				this._scheduleSave();
				return;
			}
			var date = this.oModel.getProperty("/BillDate");
			this._flushSave().then(function() {
				return that._loadBill(date);
			}).then(function(bill) {
				if (bill.items && bill.items.length) {
					// another session has a bill open
					that._applyBill(bill);
				} else {
					that.oModel.setProperty("/BillNo", bill.BillNo);
					that.oModel.setProperty("/BillNoDate", bill.BillDate);
				}
			}).catch(function(err) {
				that._showError(err);
			});
		},

		/* =========================================================== */
		/* saving                                                      */
		/* =========================================================== */

		_api: function(method, path, body) {
			var that = this;
			return new Promise(function(resolve, reject) {
				jQuery.ajax({
					url: "/api/TagBillItems/" + path,
					type: method,
					contentType: "application/json",
					dataType: "json",
					data: body ? JSON.stringify(body) : undefined,
					headers: { Authorization: that.getOwnerComponent().getModel().getHeaders().Authorization }
				}).done(resolve).fail(reject);
			});
		},

		_payload: function() {
			return {
				BillDate: this.oModel.getProperty("/BillDate") || todayKey(),
				BillNo: this.oModel.getProperty("/BillNo"),
				BillNoDate: this.oModel.getProperty("/BillNoDate"),
				items: this._filledRows().map(function(r) {
					return {
						Material: r.Material,
						Remark: String(r.Remark).trim(),
						Stamp: r.Stamp,
						GrossWt: round(parseNumber(r.GrossTxt), 3),
						LessWt: round(parseNumber(r.LessTxt), 3),
						Others: round(parseOthers(r.OthersTxt).amount, 2),
						HUID: parseOthers(r.OthersTxt).huid
					};
				})
			};
		},

		_scheduleSave: function() {
			this._dirty = true;
			this.oModel.setProperty("/SaveState", this.getResourceBundle().getText("TagSaving"));
			clearTimeout(this._saveTimer);
			this._saveTimer = setTimeout(this._save.bind(this), SAVE_DELAY);
		},

		// saves run one after another so an older request never overwrites a newer one
		_save: function() {
			var that = this;
			clearTimeout(this._saveTimer);
			this._savePromise = this._savePromise.then(function() {
				if (!that._dirty) {
					return;
				}
				that._dirty = false;
				return that._api("POST", "saveBill", that._payload()).then(function(bill) {
					// the number may change when the date changed
					that.oModel.setProperty("/BillNo", bill.BillNo);
					that.oModel.setProperty("/BillNoDate", bill.BillDate);
					if (!that._dirty) {
						that.oModel.setProperty("/SaveState", that.getResourceBundle().getText("TagSaved"));
					}
				}, function(err) {
					if (err && err.status === 409) {
						return that._recoverBill();
					}
					that._dirty = true;
					that.oModel.setProperty("/SaveState", that.getResourceBundle().getText("TagSaveFailed"));
					throw err;
				});
			});
			return this._savePromise;
		},

		/**
		 * The bill number on screen is no longer the open bill (it was cleared in another session).
		 * No open bill on the server: the items on screen are kept and saved as the next bill number.
		 * Another bill is open with items: that bill is shown, as two sessions cannot share one bill.
		 */
		_recoverBill: function() {
			var that = this;
			var oBundle = this.getResourceBundle();
			var date = this.oModel.getProperty("/BillDate") || todayKey();
			return this._loadBill(date).then(function(bill) {
				if (bill.items && bill.items.length) {
					MessageBox.warning(oBundle.getText("TagBillChanged"));
					that._applyBill(bill);
					return;
				}
				var oldNo = that.oModel.getProperty("/BillNo");
				that.oModel.setProperty("/BillNo", bill.BillNo);
				that.oModel.setProperty("/BillNoDate", bill.BillDate);
				MessageToast.show(oBundle.getText("TagBillRenumbered", [oldNo, bill.BillNo]));
				// saved with the next run of the save queue
				that._scheduleSave();
			});
		},

		_flushSave: function() {
			var that = this;
			// a failed save must not block the next one
			return this._save().catch(function(err) {
				that._savePromise = Promise.resolve();
				throw err;
			});
		},

		/* =========================================================== */
		/* print                                                       */
		/* =========================================================== */

		_validate: function() {
			var firstErr = null;
			var errRows = 0;
			var that = this;
			this._rows.forEach(function(r, i) {
				r.err = {};
				// not ticked or no item: not printed, so not checked (clears an old red mark)
				if (!r.selected || !that._hasItem(r)) {
					that._refreshRow(i);
					return;
				}
				var gross = parseNumber(r.GrossTxt);
				var less = parseNumber(r.LessTxt);
				if (!r.Material) {
					r.err.item = true;
				}
				if (!(gross > 0)) {
					r.err.gross = true;
				}
				if (less < 0 || less > gross) {
					r.err.less = true;
				}
				if (!parseOthers(r.OthersTxt).valid) {
					r.err.others = true; // neither an amount nor HUID / HUID#number
				}
				var cols = COLS.filter(function(c) { return r.err[c]; });
				if (cols.length) {
					errRows++;
					if (!firstErr) {
						firstErr = { row: i, col: cols[0] };
					}
				}
				that._refreshRow(i);
			});
			return { count: errRows, first: firstErr };
		},

		onPrint: function() {
			var oBundle = this.getResourceBundle();
			// only the ticked rows are printed (and checked)
			if (!this._itemRows().length) {
				MessageToast.show(oBundle.getText("TagNothingToPrint"));
				return;
			}
			var rows = this._selectedRows();
			if (!rows.length) {
				MessageToast.show(oBundle.getText("TagSelectToPrint"));
				return;
			}
			var res = this._validate();
			if (res.count) {
				var that = this;
				MessageBox.error(oBundle.getText("TagValidationFailed", [res.count]), {
					onClose: function() {
						that._focusCell(res.first.row, res.first.col);
					}
				});
				return;
			}
			var that2 = this;
			// print even if the save fails; the rows are still on screen
			this._flushSave().catch(function(err) {
				that2._showError(err);
			});
			this._printTags(rows);
		},

		// grid rows -> tags for the shared printer
		_printTags: function(rows) {
			var that = this;
			TagPrinter.print(rows.map(function(r) {
				var others = parseOthers(r.OthersTxt);
				return {
					ItemCode: r.ItemCode,
					ItemName: r.ItemName,
					Remark: r.Remark,
					Stamp: r.Stamp,
					GrossWt: round(parseNumber(r.GrossTxt), 3),
					LessWt: round(parseNumber(r.LessTxt), 3),
					Others: others.amount,
					HUID: others.huid
				};
			}), function() {
				// back to the grid for the next bill
				that._focusCell(that._nextBlankRow(), "item");
			});
		},

		/* =========================================================== */
		/* clear                                                       */
		/* =========================================================== */

		onClear: function() {
			var that = this;
			var oBundle = this.getResourceBundle();
			var billNo = this.oModel.getProperty("/BillNo");
			MessageBox.confirm(oBundle.getText("TagClearConfirm", [billNo]), {
				emphasizedAction: MessageBox.Action.OK,
				onClose: function(action) {
					if (action !== MessageBox.Action.OK) {
						return;
					}
					that.getView().setBusy(true);
					that._flushSave().then(function() {
						return that._api("POST", "clearBill", {
							BillNo: that.oModel.getProperty("/BillNo"),
							BillNoDate: that.oModel.getProperty("/BillNoDate"),
							NextDate: todayKey() // the next bill opens on today's date
						});
					}).then(function(bill) {
						that._rows = [];
						that._applyBill(bill);
						that.getView().setBusy(false);
						MessageToast.show(oBundle.getText("TagCleared", [billNo, bill.BillNo]));
						that._focusCell(0, "item");
					}).catch(function(err) {
						that.getView().setBusy(false);
						if (err && err.status === 409) {
							MessageBox.warning(oBundle.getText("TagBillChanged"));
							that._onRouteMatched();
							return;
						}
						that._showError(err);
					});
				}
			});
		},

		_showError: function(err) {
			var msg = this.getResourceBundle().getText("TagSaveFailed");
			if (err && err.responseJSON && err.responseJSON.error && err.responseJSON.error.message) {
				msg = err.responseJSON.error.message;
			} else if (err && err.message) {
				msg = err.message;
			}
			if (err && err.status === 401) {
				msg = "Session expired, please login again";
			}
			MessageBox.error(msg);
		}
	});
});
