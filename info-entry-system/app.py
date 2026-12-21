# -*- coding: utf-8 -*-
"""
信息录入系统 2.0（学生资助 · 单机离线版）

模块：① 学费补偿、贷款代偿  ② 学费减免  ③ 临时困难补助
能力：自定义字段、增删改查、关键字搜索、查重提醒、Excel/CSV 批量导入、
      模板下载、CSV/Excel 导出、单实例、本地 JSON 存储、旧数据自动迁移
"""

import csv
import itertools
import json
import os
import queue
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import zipfile
from datetime import datetime, timedelta
from xml.etree import ElementTree as ET


def _ascii_tcl_env():
    """打包版放在含中文的目录里时，Tcl 用 ANSI 编码读 TCL_LIBRARY 会找不到 init.tcl，
    这里改成 8.3 短路径（纯 ASCII），双击就能启动。"""
    if not getattr(sys, "frozen", False):
        return
    base = getattr(sys, "_MEIPASS", "") or ""
    if not base or all(ord(ch) < 128 for ch in base):
        return
    try:
        import ctypes
        buf = ctypes.create_unicode_buffer(1024)
        for name, sub in (("TCL_LIBRARY", "_tcl_data"), ("TK_LIBRARY", "_tk_data")):
            target = os.path.join(base, sub)
            if os.path.isdir(target) and ctypes.windll.kernel32.GetShortPathNameW(target, buf, 1024):
                os.environ[name] = buf.value
    except Exception:
        pass


_ascii_tcl_env()

import tkinter as tk
from tkinter import ttk, messagebox, filedialog

APP_NAME = "信息录入系统"
APP_ID = "InfoEntry"
APP_VERSION = "2.2.0"
SINGLE_INSTANCE_PORT = 47820
DISPLAY_LIMIT = 3000          # 列表最多显示的行数（超过时用搜索缩小范围）

MODULE_DEFS = [
    ("compensation", "学费补偿、贷款代偿"),
    ("reduction", "学费减免"),
    ("grant", "临时困难补助"),
]
MODULE_LABEL = dict(MODULE_DEFS)
MODULE_ORDER = [k for k, _ in MODULE_DEFS]
CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"

FIELD_TYPES = [
    ("text", "单行文本"),
    ("textarea", "多行文本"),
    ("number", "数字"),
    ("date", "日期"),
    ("select", "下拉选择"),
]
TYPE_LABEL = dict(FIELD_TYPES)
LABEL_TYPE = {v: k for k, v in FIELD_TYPES}

NAME_CANDIDATES = ("姓名", "学生姓名", "人员姓名", "职工姓名")
ID_CANDIDATES = ("身份证号", "身份证号码", "身份证", "证件号码")
NOTE_CANDIDATES = ("备注", "说明", "情况说明")

# --------------------------------------------------------------------------
# 设计令牌（design-ui/设计规范.html v1.0）
# 蓝色只代表「可操作」：主按钮、选中页签线、链接、焦点框。
# --------------------------------------------------------------------------
PRIMARY = "#1B62A8"
PRIMARY_HOVER = "#175490"
PRIMARY_ACTIVE = "#12457A"
PRIMARY_TINT = "#E9F1FB"
PRIMARY_BORDER = "#C3D9F0"
PRIMARY_DISABLED = "#C7D3E0"
CANVAS = "#F3F4F6"
SURFACE = "#FFFFFF"
SUBTLE = "#F8F9FA"
BORDER = "#E3E6EA"
BORDER_STRONG = "#CDD3DA"
TEXT = "#1B1F24"
TEXT_2 = "#58616B"
TEXT_3 = "#6E7781"
TEXT_DISABLED = "#A8AFB7"
SUCCESS = "#0E7C5A"
SUCCESS_BG = "#ECF7F1"
SUCCESS_BORDER = "#BFE3D2"
WARNING = "#B45309"
WARNING_BG = "#FFFBF2"
WARNING_BORDER = "#F2DDB8"
DANGER = "#B42318"
DANGER_BG = "#FDF6F5"
DANGER_BORDER = "#F0CDC9"
ROW_SELECTED = "#E9F1FB"
ROW_LINE = "#F1F3F5"
TAB_ACTIVE_BG = "#F1F6FC"
TAB_BADGE_BG = "#F0F2F5"
TAB_BADGE_ON = "#DCE9F8"
HOVER_SOFT = "#F7F9FB"
PRESS_SOFT = "#F0F2F5"

# 旧常量名保留为令牌别名，避免遗漏的裸色
COLOR_BG = CANVAS
COLOR_CARD = SURFACE
COLOR_PRIMARY = PRIMARY
COLOR_TEXT = TEXT
COLOR_MUTED = TEXT_2
COLOR_LINE = BORDER

# 尺寸缩放：96 DPI 时约 1.0；125% 约 1.25。px 值统一走 px()。
SCALE = 1.0
FONT_FAMILY = "Microsoft YaHei UI"


def px(value):
    """把设计稿 px 换算为当前 DPI 的像素。"""
    return int(round(float(value) * SCALE))


# --------------------------------------------------------------------------
# 基础设施
# --------------------------------------------------------------------------
def default_data_dir():
    base = os.environ.get("APPDATA") or os.path.expanduser("~/.local/share")
    return os.path.join(base, APP_ID)


_DATA_DIR = None


def get_data_dir():
    override = os.environ.get("INFOENTRY_DATA_DIR")
    if override:
        return override
    return _DATA_DIR or default_data_dir()


def set_data_dir(path):
    global _DATA_DIR
    _DATA_DIR = os.path.abspath(path) if path else default_data_dir()


def settings_file():
    return os.path.join(default_data_dir(), "settings.json")


def load_settings():
    try:
        with open(settings_file(), "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings(data):
    path = settings_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def dir_available(path):
    """目录存在且可写。"""
    try:
        if not path or not os.path.isdir(path):
            return False
        probe = os.path.join(path, ".infoentry_write_test")
        with open(probe, "w", encoding="utf-8") as f:
            f.write("ok")
        os.remove(probe)
        return True
    except OSError:
        return False


def same_path(a, b):
    try:
        return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))
    except OSError:
        return os.path.normcase(os.path.abspath(a)) == os.path.normcase(os.path.abspath(b))


def log_error(context, detail=""):
    """异常详情写进数据目录的 error.log；界面只给友好提示。"""
    try:
        path = os.path.join(get_data_dir(), "error.log")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write("\n[%s] %s\n%s\n" % (datetime.now().isoformat(timespec="seconds"), context, detail))
    except OSError:
        pass


def resource_path(name):
    base = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
    return os.path.join(base, name)


def pick_field(fields, candidates):
    """按字段名精确匹配，其次模糊匹配。"""
    for cand in candidates:
        for f in fields:
            if f["name"].strip() == cand:
                return f
    for cand in candidates:
        for f in fields:
            if cand in f["name"]:
                return f
    return None


def norm_text(v):
    return re.sub(r"\s+", "", str(v or ""))


def norm_id(v):
    return norm_text(v).upper()


_HEADER_PUNCT = re.compile(r"[\s()\[\]【】《》「」『』:：、,，.。;；·\-—_/\\|*#＊\"'“”‘’]+")
_HEADER_PAREN = re.compile(r"\([^)]*\)")

# 真实台账里常见的同义列名（左侧为系统字段名）
FIELD_ALIASES = {
    "姓名": ("学生姓名", "人员姓名", "职工姓名", "名字", "学生名字"),
    "学生姓名": ("姓名", "人员姓名", "职工姓名", "名字", "学生名字"),
    "身份证号": ("身份证号码", "身份证", "证件号码", "身份证件号", "身份证件号码"),
    "学号": ("学籍号", "学号编号"),
    "院系": ("系别", "所在院系", "院系名称", "院（系）", "系（院）", "系部"),
    "专业": ("所学专业", "专业名称"),
    "年级": ("年级班级", "所在年级"),
    "性别": ("性别",),
    "民族": ("民族",),
    "政治面貌": ("政治面貌", "面貌"),
    "学历（本科/专科/专升本）": ("学历", "学历层次"),
    "学制（年）": ("学制", "学制年限"),
    "本人联系方式": ("联系电话", "联系方式", "电话", "手机号", "手机号码", "本人电话"),
    "其他人联系方式（需填报两个）": ("其他联系方式", "家长联系方式", "家庭联系电话", "备用联系方式"),
    "补偿/代偿类型": ("补偿类型", "代偿类型", "资助类型", "补偿代偿类型"),
    "应缴纳学费金额（元）": ("应缴纳学费金额", "应缴学费", "申请金额", "学费金额"),
    "实际补偿/代偿金额（元）": ("实际补偿金额", "实际代偿金额", "补偿金额", "代偿金额", "实发金额"),
    "入学时间": ("入学日期", "入学年月"),
    "入伍时间": ("入伍日期", "入伍年月"),
    "退役时间": ("退役日期", "退役年月"),
    "毕业时间（用于毕业生服兵役学费补偿情况）": ("毕业时间", "毕业日期"),
    "系统录入时间": ("录入时间",),
    "移交时间": ("档案移交时间",),
    "补偿时间": ("补偿发放时间", "发放时间"),
    "发放金额": ("补助金额", "金额", "发放金额", "资助金额"),
    "评定原因": ("困难类型", "困难原因", "申请原因", "评定理由", "困难等级"),
    "接收时间": ("接收日期", "发放时间", "到账时间"),
    "是否报账": ("报账情况", "是否已报账"),
    "备注": ("说明", "情况说明", "备注说明"),
    "减免类型": ("资助类型", "减免项目"),
    "退役复学时间": ("复学时间", "退役复学日期"),
    "剩余就读年限": ("剩余学年", "剩余年限"),
    "复学后应缴纳学费总金额（元）": ("复学后应缴学费", "应缴学费总额"),
    "实际减免金额（元）": ("实际减免金额", "减免金额", "实免金额"),
    "是否录入系统": ("录入系统", "是否已录入"),
}


def header_key(text):
    """表头归一化：去空白、去括号说明（含（元）（本科/专科））、去标点。"""
    t = str(text or "")
    t = (t.replace("（", "(").replace("）", ")").replace("【", "(")
         .replace("】", ")").replace("〔", "(").replace("〕", ")"))
    t = _HEADER_PAREN.sub("", t)
    t = _HEADER_PUNCT.sub("", t)
    return t.lower()


def field_keys(field):
    keys = {header_key(field.get("name"))}
    for alias in FIELD_ALIASES.get(field.get("name"), ()):
        keys.add(header_key(alias))
    keys.discard("")
    return keys


def match_headers(headers, fields):
    """把导入文件表头映射到字段 id。

    返回 (mapping{fid: 列名}, unmatched[列名], ambiguous[列名])。
    mapping 优先精确/别名归一匹配，其次唯一包含匹配；无法识别的列单独返回，
    由界面明确提示，避免「某列有值、导入后整列为空」的静默落空。
    """
    lookup = {}
    for f in fields:
        for key in field_keys(f):
            lookup.setdefault(key, f["id"])
    mapping, used = {}, set()
    for h in headers:
        if not h:
            continue
        fid = lookup.get(header_key(h))
        if fid and fid not in used:
            mapping[fid] = h
            used.add(fid)
    leftover = [h for h in headers if h and h not in mapping.values()]
    ambiguous = []
    for h in leftover:
        key = header_key(h)
        if len(key) < 3:
            continue
        cands = [f for f in fields if f["id"] not in used
                 and len(header_key(f["name"])) >= 3
                 and (header_key(f["name"]) in key or key in header_key(f["name"]))]
        if len(cands) == 1:
            mapping[cands[0]["id"]] = h
            used.add(cands[0]["id"])
        elif len(cands) > 1:
            ambiguous.append(h)
    unmatched = [h for h in headers if h and h not in mapping.values()]
    return mapping, unmatched, ambiguous


def safe_filename(name, fallback="导出"):
    """去掉 Windows 文件名非法字符。"""
    text = re.sub(r'[\\/:*?"<>|\r\n\t]', "", str(name or "")).strip(" .")
    return text or fallback


def normalize_date(text):
    """把常见的日期写法统一成 YYYY-MM-DD；无法识别返回 None。"""
    t = str(text or "").strip()
    if not t:
        return ""
    t = (t.replace("年", "-").replace("月", "-").replace("日", "")
         .replace("/", "-").replace(".", "-").strip())
    for fmt in ("%Y-%m-%d", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y%m%d"):
        try:
            return datetime.strptime(t, fmt).strftime("%Y-%m-%d")
        except ValueError:
            pass
    if re.fullmatch(r"\d{5}(\.\d+)?", t):
        serial = float(t)
        if 20000 < serial < 80000:
            return (datetime(1899, 12, 30) + timedelta(days=serial)).strftime("%Y-%m-%d")
    return None


_RECORD_SEQ = itertools.count(1)


def new_record_id():
    """毫秒 + 进程内自增，避免同一毫秒内批量导入生成重复主键。"""
    return "r_%d_%d" % (int(time.time() * 1000), next(_RECORD_SEQ))


# --------------------------------------------------------------------------
# 默认字段（按学校实际台账表头）
# --------------------------------------------------------------------------
def _f(fid, name, ftype="text", required=False, options=None):
    item = {"id": fid, "name": name, "type": ftype, "required": required}
    if options:
        item["options"] = list(options)
    return item


def module_fields(key):
    if key == "compensation":
        # 依据《学生服义务兵役详表（2026.9.23）》第 2 行表头
        return [
            _f("c01", "姓名", "text", True),
            _f("c02", "身份证号"),
            _f("c03", "学号"),
            _f("c04", "性别", "select", False, ["男", "女"]),
            _f("c05", "民族"),
            _f("c06", "政治面貌"),
            _f("c07", "院系"),
            _f("c08", "专业"),
            _f("c09", "学历（本科/专科/专升本）"),
            _f("c10", "学制（年）"),
            _f("c11", "年级"),
            _f("c12", "入学时间", "date"),
            _f("c13", "入伍时间", "date"),
            _f("c14", "退役时间", "date"),
            _f("c15", "毕业时间（用于毕业生服兵役学费补偿情况）", "date"),
            _f("c16", "学生类型（在校生/毕业生）", "select", False, ["在校生", "毕业生"]),
            _f("c17", "本人联系方式"),
            _f("c18", "其他人联系方式（需填报两个）"),
            _f("c19", "补偿/代偿类型", "select", False, ["学费补偿", "贷款代偿"]),
            _f("c20", "应缴纳学费金额（元）", "number"),
            _f("c21", "实际补偿/代偿金额（元）", "number"),
            _f("c22", "银行卡号"),
            _f("c23", "开户行"),
            _f("c24", "行联号"),
            _f("c25", "是否录入系统", "select", False, ["是", "否"]),
            _f("c26", "系统录入时间", "date"),
            _f("c27", "是否移交档案室", "select", False, ["是", "否"]),
            _f("c28", "移交时间", "date"),
            _f("c29", "是否补偿", "select", False, ["是", "否"]),
            _f("c30", "补偿时间", "date"),
            _f("c31", "备注", "textarea"),
        ]
    if key == "reduction":
        # 未提供台账，按同类资助业务（退役复学学费减免）常用口径预置，可自行修改
        return [
            _f("d01", "姓名", "text", True),
            _f("d02", "身份证号"),
            _f("d03", "学号"),
            _f("d04", "性别", "select", False, ["男", "女"]),
            _f("d05", "民族"),
            _f("d06", "政治面貌"),
            _f("d07", "院系"),
            _f("d08", "专业"),
            _f("d09", "学历（本科/专科/专升本）"),
            _f("d10", "学制（年）"),
            _f("d11", "年级"),
            _f("d12", "减免类型", "select", False, ["退役复学学费减免", "应征入伍学费减免", "其他"]),
            _f("d13", "入学时间", "date"),
            _f("d14", "入伍时间", "date"),
            _f("d15", "退役时间", "date"),
            _f("d16", "退役复学时间", "date"),
            _f("d17", "剩余就读年限"),
            _f("d18", "复学后应缴纳学费总金额（元）", "number"),
            _f("d19", "第一年应减免学费（学年/元）"),
            _f("d20", "第二年应减免学费（学年/元）"),
            _f("d21", "第三年应减免学费（学年/元）"),
            _f("d22", "第四年应减免学费（学年/元）"),
            _f("d23", "实际减免金额（元）", "number"),
            _f("d24", "是否录入系统", "select", False, ["是", "否"]),
            _f("d25", "备注", "textarea"),
        ]
    # 依据《2026年临时困难补助接收表》第 2 行表头
    return [
        _f("g01", "学生姓名", "text", True),
        _f("g02", "学号"),
        _f("g03", "系别"),
        _f("g04", "发放金额", "number"),
        _f("g05", "评定原因", "textarea"),
        _f("g06", "接收时间", "date"),
        _f("g07", "是否报账", "select", False, ["是", "否"]),
        _f("g08", "备注", "textarea"),
    ]


# 2.1 及更早版本的默认字段名（用于升级时按名称搬运数据）
OLD_DEFAULT_NAMES = {
    "compensation": ["姓名", "身份证号", "联系电话", "学校/工作单位", "补偿类型", "申请金额(元)", "备注"],
    "reduction": ["姓名", "身份证号", "联系电话", "院系/专业", "减免学年", "减免金额(元)", "备注"],
    "grant": ["姓名", "身份证号", "联系电话", "班级", "困难类型", "补助金额(元)", "备注"],
}

# 旧字段名 → 新表头字段名（None 表示没有语义对应的新列，保留为「旧版-原名」）
MIGRATION_MAP = {
    "compensation": {
        "姓名": "姓名",
        "身份证号": "身份证号",
        "联系电话": "本人联系方式",
        "申请金额(元)": "应缴纳学费金额（元）",
        "补偿类型": "补偿/代偿类型",
        "备注": "备注",
        "学校/工作单位": None,
    },
    "reduction": {
        "姓名": "姓名",
        "身份证号": "身份证号",
        "联系电话": None,
        "院系/专业": "院系",
        "减免学年": None,
        "减免金额(元)": "实际减免金额（元）",
        "备注": "备注",
    },
    "grant": {
        "姓名": "学生姓名",
        "身份证号": "身份证号",
        "联系电话": None,
        "班级": "系别",
        "困难类型": "评定原因",
        "补助金额(元)": "发放金额",
        "备注": "备注",
    },
}


def default_data():
    mods = {}
    for key in MODULE_ORDER:
        mods[key] = {
            "name": MODULE_LABEL[key],
            "builtin": True,
            "fields": module_fields(key),
            "fieldsVersion": 3,
            "fieldsMigrated": 3,
            "records": [],
            "nextSeq": 1,
        }
    return {"version": 3, "activeModule": MODULE_ORDER[0],
            "moduleOrder": list(MODULE_ORDER), "modules": mods}


class DuplicateError(Exception):
    """保存时发现同模块内已存在相同人员。"""

    def __init__(self, matches):
        super().__init__("该人员已录入")
        self.matches = matches


class Store:
    """全部数据保存在一个 JSON 文件里，写入用「临时文件 + 替换」。"""

    def __init__(self, path):
        self.path = path
        self.backup = path + ".bak"
        self.note = ""
        self.data = self._load()
        if self._repair_ids():
            try:
                self.save()
            except OSError:
                pass

    def _repair_ids(self):
        """修复早期版本可能出现的重复记录主键（同一毫秒批量新增）。"""
        changed = False
        for mod in self.data.get("modules", {}).values():
            seen = set()
            for rec in mod.get("records") or []:
                rid = rec.get("id")
                if not rid or rid in seen:
                    rec["id"] = new_record_id()
                    changed = True
                seen.add(rec["id"])
        return changed

    # ---------- 读写 ----------
    def _write(self, data, rotate=True):
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        if rotate and os.path.exists(self.path):
            try:
                with open(self.path, "rb") as f:
                    old = f.read()
                with open(self.backup, "wb") as f:
                    f.write(old)
            except OSError:
                pass
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, self.path)

    def _load(self):
        if not os.path.exists(self.path):
            data = default_data()
            self._write(data)
            return data
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                raise ValueError("数据文件内容不是对象：%r" % type(data).__name__)
        except (OSError, ValueError):
            data = None
            bad_name = ""
            bad = self.path + ".corrupt-" + datetime.now().strftime("%Y%m%d-%H%M%S")
            try:
                # 先把坏文件挪走，再写修复结果：否则 _write 会把坏内容复制进 .bak
                os.replace(self.path, bad)
                bad_name = os.path.basename(bad)
            except OSError:
                pass
            if os.path.exists(self.backup):
                try:
                    with open(self.backup, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    if not isinstance(data, dict):
                        data = None
                except (OSError, ValueError):
                    data = None
            if data is None:
                data = default_data()
                self._write(data)
                self.note = ("数据文件无法读取，已另存为 %s 并新建空数据。" % bad_name
                             if bad_name else "数据文件无法读取，已新建空数据。")
                return data
            self.note = "主数据文件损坏，已从备份文件恢复。"
            if bad_name:
                self.note += "原文件另存为 %s。" % bad_name
            # 恢复结果立即落盘：重启不再反复走恢复，也不会把坏内容写进 .bak
            self._write(data)
        return self._normalize(data)

    def _normalize(self, data):
        """兼容 v1（单表）、v2（固定三模块），统一升级为 v3（可自定义表）。"""
        if isinstance(data, dict) and isinstance(data.get("modules"), dict):
            mods = data["modules"]
            order = [k for k in (data.get("moduleOrder") or MODULE_ORDER) if k in mods]
            for key in MODULE_ORDER:
                if key not in mods and key not in order:
                    mods[key] = {
                        "name": MODULE_LABEL[key], "builtin": True,
                        "fields": module_fields(key), "fieldsVersion": 3, "fieldsMigrated": 3,
                        "records": [], "nextSeq": 1,
                    }
                    order.append(key)
            for key, mod in mods.items():
                mod.setdefault("name", MODULE_LABEL.get(key) or key)
                mod.setdefault("builtin", key in MODULE_ORDER)
                mod.setdefault("fields", module_fields(key) if key in MODULE_ORDER else [])
                mod.setdefault("records", [])
                mod.setdefault("nextSeq", 1)
                for r in mod["records"]:
                    r.setdefault("values", {})
                    if r.get("seq", 0) >= mod["nextSeq"]:
                        mod["nextSeq"] = r["seq"] + 1
            for key in mods:
                if key not in order:
                    order.append(key)
            data["moduleOrder"] = order
            if data.get("activeModule") not in mods:
                data["activeModule"] = order[0]

            # v2 → v3：内置表字段换成实际台账表头（数据按字段名搬运，不丢）
            old_version = int(data.get("version") or 2)
            if old_version < 3:
                self._backup_before("v3")
            changed = []
            for key in MODULE_ORDER:
                mod = mods.get(key)
                if mod is None:
                    continue
                if self._upgrade_module(mod, key):
                    changed.append("%s（%d 个字段）" % (mod["name"], len(mod["fields"])))
                mod.setdefault("fieldsVersion", 3)
            if changed:
                text = ("已按实际台账表头更新字段：%s。原有数据已按字段名搬运，未丢失；"
                        "无法对应的旧字段保留在表尾（名称前缀「旧版-」）。" % "、".join(changed))
                self.note = (self.note + "\n" if self.note else "") + text
            if old_version < 3 or changed:
                data["version"] = 3
                try:
                    self._write(data)
                except OSError:
                    pass
            data["version"] = 3
            return data

        # ---- v1 → v3 迁移：旧表结构与记录整体搬到「学费补偿、贷款代偿」，
        #      并按 MIGRATION_MAP 换成真实台账表头（不认识的字段保留「旧版-」） ----
        old_fields = data.get("fields") or []
        old_records = data.get("records") or []
        backup_name = ""
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                raw = f.read()
            backup = self.path.replace(".json", "") + ".v1-backup-%s.json" % datetime.now().strftime("%Y%m%d-%H%M%S")
            with open(backup, "w", encoding="utf-8") as f:
                f.write(raw)
            backup_name = os.path.basename(backup)
        except OSError:
            pass

        new = default_data()
        mod = new["modules"]["compensation"]
        if old_fields:
            mod["fields"] = [dict(f, id=f.get("id") or "v1_%d" % i) for i, f in enumerate(old_fields)]
        seq = 1
        for r in old_records:
            r.setdefault("values", {})
            r["seq"] = r.get("seq") or seq
            seq = max(seq, r["seq"]) + 1
        if old_records:
            mod["records"] = old_records
        mod["nextSeq"] = seq
        self._upgrade_module(mod, "compensation", v1=True)
        self._write(new)

        self.note = ("已从旧版升级：原有 %d 个字段、%d 条记录已迁移到「学费补偿、贷款代偿」，"
                     "并按实际台账表头重排字段（无法对应的旧字段保留在表尾，名称前缀「旧版-」）。"
                     % (len(old_fields), len(old_records)))
        if backup_name:
            self.note += "升级前的旧文件另存为 %s。" % backup_name
        return new

    def _backup_before(self, tag, suggested=""):
        """升级/删除等破坏性操作前留一份长期备份（不会被下一次保存覆盖）。"""
        try:
            if not os.path.exists(self.path):
                return ""
            name = suggested or "data.before-%s-%s.json" % (
                tag, datetime.now().strftime("%Y%m%d-%H%M%S"))
            target = os.path.join(os.path.dirname(self.path), name)
            shutil.copy2(self.path, target)
            return name
        except OSError:
            return ""

    def _upgrade_module(self, mod, key, v1=False):
        """单个内置表：旧字段 → 新表头。用 fieldsMigrated 标记保证幂等。"""
        old_fields = mod.get("fields") or []
        old_names = [f.get("name") for f in old_fields]
        new_fields = module_fields(key)
        if not v1:
            if int(mod.get("fieldsMigrated") or 0) >= 3:
                return False
            old_hits = len(set(old_names) & set(OLD_DEFAULT_NAMES.get(key) or []))
            # 旧表头（7 个默认列）或明显字段不足（曾经被旧版错误升级过的 v1/v2 数据）都要升级
            if old_hits < 3 and len(old_fields) >= len(new_fields):
                mod["fieldsMigrated"] = 3
                mod["fieldsVersion"] = 3
                return False
            mod["fieldsMigrated"] = 3
        by_name = {f["name"]: f for f in new_fields}
        # 旧列名可能是别名（学生姓名/身份证号码/手机号/申请金额…），与导入共用同一套归一化
        by_key = {}
        for f in new_fields:
            for k in field_keys(f):
                by_key.setdefault(k, f)
        mapping = MIGRATION_MAP.get(key) or {}
        leftover = {}
        for rec in mod.get("records") or []:
            vals = rec.get("values") or {}
            moved = {}
            for of in old_fields:
                v = vals.get(of["id"], "")
                target_name = mapping.get(of["name"], of["name"])
                target = by_name.get(target_name) if target_name else None
                if target is None and of.get("name"):
                    target = by_key.get(header_key(of["name"]))
                if target is not None:
                    if str(moved.get(target["id"], "")).strip():
                        continue      # 两列落到同一新字段时保留先出现的非空值
                    moved[target["id"]] = v
                elif str(v or "").strip():
                    leftover.setdefault(of["id"], of)
                    moved[of["id"]] = v
            rec["values"] = moved
        if not v1:
            # 记录里没有值、但也确实认不出的旧字段，丢弃列定义（数据为空，无损失）
            pass
        for oid, of in leftover.items():
            item = dict(of)
            item["name"] = "旧版-" + item["name"]
            new_fields.append(item)
        mod["fields"] = new_fields
        mod["fieldsVersion"] = 3
        mod["fieldsMigrated"] = 3
        return True

    def save(self, rotate=True):
        self._write(self.data, rotate=rotate)

    def _snapshot(self):
        """写盘前的深拷贝：写盘失败时用它把内存恢复原样，避免幻影数据。"""
        return json.loads(json.dumps(self.data, ensure_ascii=False))

    def _save_or_rollback(self, snapshot, rotate=True):
        try:
            self.save(rotate=rotate)
        except OSError:
            self.data = snapshot
            raise

    def reload(self, path):
        """切换到新的数据文件（目录迁移后使用）。"""
        self.path = path
        self.backup = path + ".bak"
        self.note = ""
        self.data = self._load()

    # ---------- 模块（表） ----------
    @property
    def active(self):
        key = self.data.get("activeModule")
        return key if key in self.data["modules"] else self.module_order()[0]

    @active.setter
    def active(self, key):
        if key in self.data["modules"]:
            self.data["activeModule"] = key

    def module_order(self):
        mods = self.data["modules"]
        order = [k for k in (self.data.get("moduleOrder") or []) if k in mods]
        for k in mods:
            if k not in order:
                order.append(k)
        return order

    def modules(self):
        return [(k, self.label(k)) for k in self.module_order()]

    def label(self, key):
        mod = self.data["modules"].get(key) or {}
        return mod.get("name") or MODULE_LABEL.get(key) or key

    def prefix(self, key):
        order = self.module_order()
        i = order.index(key) if key in order else 0
        return CIRCLED[i] if i < len(CIRCLED) else "%d." % (i + 1)

    def is_builtin(self, key):
        return bool((self.data["modules"].get(key) or {}).get("builtin"))

    def create_table(self, name, fields):
        name = (name or "").strip()
        if not name:
            raise ValueError("表名不能为空")
        if any(name == self.label(k) for k in self.module_order()):
            raise ValueError("已存在同名的表：「%s」" % name)
        key = "t_%d" % int(time.time() * 1000)
        while key in self.data["modules"]:
            key += "x"
        snapshot = self._snapshot()
        self.data["modules"][key] = {
            "name": name, "builtin": False, "fields": [], "records": [], "nextSeq": 1,
        }
        self.data["moduleOrder"].append(key)
        try:
            self.set_fields(fields or [], key)
        except OSError:
            self.data = snapshot
            raise
        self.data["activeModule"] = key
        self._save_or_rollback(snapshot)
        return key

    def rename_table(self, key, name):
        name = (name or "").strip()
        if not name:
            raise ValueError("表名不能为空")
        if any(k != key and self.label(k) == name for k in self.module_order()):
            raise ValueError("已存在同名的表：「%s」" % name)
        snapshot = self._snapshot()
        self.mod(key)["name"] = name
        self._save_or_rollback(snapshot)

    def delete_backup_name(self, key):
        """删除表之前要写的独立备份文件名（先算出来，好在确认弹窗里给用户看）。"""
        return "data.before-delete-%s-%s.json" % (key, datetime.now().strftime("%Y%m%d-%H%M%S"))

    def delete_table(self, key, backup_name=""):
        if len(self.module_order()) <= 1:
            raise ValueError("至少要保留一张表，不能删除最后一张。")
        if key not in self.data["modules"]:
            raise ValueError("表不存在")
        if self.is_builtin(key):
            raise ValueError("内置表「%s」不能删除，如需隐藏请改名后使用其他表。" % self.label(key))
        records = len(self.mod(key)["records"])
        backup = self._backup_before("delete-%s" % key, suggested=backup_name)
        snapshot = self._snapshot()
        # 删除这一刻把 .bak 固定成「删除前」的完整数据；这次写入不再轮转 .bak
        try:
            if os.path.exists(self.path):
                shutil.copy2(self.path, self.backup)
        except OSError:
            pass
        self.data["modules"].pop(key)
        self.data["moduleOrder"] = [k for k in self.data["moduleOrder"] if k != key]
        if self.data.get("activeModule") == key:
            self.data["activeModule"] = self.module_order()[0]
        self._save_or_rollback(snapshot, rotate=False)
        return {"records": records, "backup": backup}

    def mod(self, key=None):
        return self.data["modules"][key or self.active]

    def mod_fields(self, key=None):
        return self.mod(key)["fields"]

    def mod_records(self, key=None):
        return sorted(self.mod(key)["records"], key=lambda r: r.get("seq", 0), reverse=True)

    def count(self, key):
        return len(self.mod(key)["records"])

    # ---------- 字段 ----------
    def set_fields(self, fields, key=None):
        mod = self.mod(key)
        cleaned = []
        for i, f in enumerate(fields):
            name = (f.get("name") or "").strip()
            if not name:
                raise ValueError("第 %d 个字段的名称不能为空" % (i + 1))
            ftype = f.get("type") if f.get("type") in TYPE_LABEL else "text"
            item = {
                "id": f.get("id") or "f_%d_%d" % (int(time.time() * 1000), i),
                "name": name,
                "type": ftype,
                "required": bool(f.get("required")),
            }
            if ftype == "select":
                item["options"] = [o.strip() for o in (f.get("options") or []) if o.strip()]
            cleaned.append(item)
        keep = {f["id"] for f in cleaned}
        snapshot = self._snapshot()
        for r in mod["records"]:
            for k in list(r["values"].keys()):
                if k not in keep:
                    del r["values"][k]
        mod["fields"] = cleaned
        self._save_or_rollback(snapshot)

    # ---------- 校验 ----------
    def prepare(self, values, key=None, lenient=False):
        """清洗 + 类型校验 + 必填校验，返回规范化后的 values。

        lenient=True 用于批量导入：数字/日期/下拉等格式不规范的单元格保留原文，
        只拦截必填为空的行，避免几千行导入时因个别格式问题整行丢失。
        """
        fields = self.mod_fields(key)
        clean = {}
        for f in fields:
            v = str(values.get(f["id"], "") or "").strip()
            if f["type"] == "number" and v:
                v = v.replace(",", "").replace("，", "").replace(" ", "")
                try:
                    float(v)
                except ValueError:
                    if not lenient:
                        raise ValueError("「%s」必须填写数字" % f["name"])
            elif f["type"] == "date" and v:
                d = normalize_date(v)
                if d is None:
                    if not lenient:
                        raise ValueError("「%s」日期格式不正确（示例 2024-01-31）" % f["name"])
                else:
                    v = d
            elif f["type"] == "select" and v and f.get("options") and v not in f["options"]:
                if not lenient:
                    raise ValueError("「%s」只能填：%s" % (f["name"], "、".join(f["options"])))
            clean[f["id"]] = v

        for f in fields:
            if f.get("required") and not clean.get(f["id"]):
                raise ValueError("「%s」为必填项" % f["name"])

        id_f = pick_field(fields, ID_CANDIDATES)
        if id_f and not lenient:
            vid = norm_id(clean.get(id_f["id"], ""))
            if vid and re.fullmatch(r"[0-9Xx]+", vid) and len(vid) not in (15, 18):
                raise ValueError("「%s」应为 15 位或 18 位" % id_f["name"])
        return clean

    # ---------- 查重 ----------
    def person_key(self, values, key=None):
        fields = self.mod_fields(key)
        name_f = pick_field(fields, NAME_CANDIDATES)
        id_f = pick_field(fields, ID_CANDIDATES)
        name = norm_text(values.get(name_f["id"], "")) if name_f else ""
        idc = norm_id(values.get(id_f["id"], "")) if id_f else ""
        return name, idc

    def find_duplicates(self, values, key=None, exclude_id=None):
        fields = self.mod_fields(key)
        name_f = pick_field(fields, NAME_CANDIDATES)
        id_f = pick_field(fields, ID_CANDIDATES)
        name = norm_text(values.get(name_f["id"], "")) if name_f else ""
        if not name:
            return []
        idc = norm_id(values.get(id_f["id"], "")) if id_f else ""
        out = []
        for r in self.mod_records(key):
            if r["id"] == exclude_id:
                continue
            if name_f and norm_text(r["values"].get(name_f["id"], "")) != name:
                continue
            other = norm_id(r["values"].get(id_f["id"], "")) if id_f else ""
            # 任一方身份证号为空时，仅按姓名判断
            if idc and other and idc != other:
                continue
            out.append(r)
        return out

    # ---------- 增删改 ----------
    def ensure_note_field(self, key=None):
        """本表没有备注类字段时补一个「备注」，让重复原因在界面可见。"""
        fields = self.mod_fields(key)
        note_f = pick_field(fields, NOTE_CANDIDATES)
        if note_f:
            return note_f
        stamp = int(time.time() * 1000)
        fid = "n_%d" % stamp
        while any(f["id"] == fid for f in fields):
            fid += "x"
        item = {"id": fid, "name": "备注", "type": "textarea", "required": False}
        snapshot = self._snapshot()
        fields.append(item)
        for r in self.mod(key)["records"]:
            r["values"].setdefault(fid, "")
        self._save_or_rollback(snapshot)
        return item

    def _merge_reason(self, clean, reason, key=None):
        reason = (reason or "").strip()[:500]
        note_f = pick_field(self.mod_fields(key), NOTE_CANDIDATES)
        if note_f and reason:
            old = str(clean.get(note_f["id"], "") or "")
            text = "重复录入原因：" + reason
            if text in old:
                return clean
            merged = (old + "\n" + text).strip() if old else text
            clean[note_f["id"]] = merged[:2000]
        return clean

    def create(self, values, key=None, allow_duplicate=False, dup_reason=""):
        mod = self.mod(key)
        clean = self.prepare(values, key)
        dups = self.find_duplicates(clean, key)
        reason = (dup_reason or "").strip()
        snapshot = self._snapshot()
        if dups:
            if not allow_duplicate:
                raise DuplicateError(dups)
            if not reason:
                raise ValueError("该人员已录入，重复录入必须在备注中写清原因")
            self.ensure_note_field(key)
            clean = self._merge_reason(clean, reason, key)
        now = datetime.now().isoformat(timespec="seconds")
        seq = mod.get("nextSeq", 1)
        rec = {
            "id": new_record_id(),
            "seq": seq,
            "values": clean,
            "createdAt": now,
            "updatedAt": now,
        }
        if dups:
            rec["dupReason"] = reason
        mod["records"].append(rec)
        mod["nextSeq"] = seq + 1
        self._save_or_rollback(snapshot)
        return rec

    def update(self, rid, values, key=None, allow_duplicate=False, dup_reason=""):
        clean = self.prepare(values, key)
        dups = self.find_duplicates(clean, key, exclude_id=rid)
        reason = (dup_reason or "").strip()
        snapshot = self._snapshot()
        if dups:
            if not allow_duplicate:
                raise DuplicateError(dups)
            if not reason:
                raise ValueError("该人员已录入，重复录入必须在备注中写清原因")
            self.ensure_note_field(key)
            clean = self._merge_reason(clean, reason, key)
        for rec in self.mod(key)["records"]:
            if rec["id"] == rid:
                rec["values"] = clean
                rec["updatedAt"] = datetime.now().isoformat(timespec="seconds")
                if dups:
                    rec["dupReason"] = reason
                self._save_or_rollback(snapshot)
                return rec
        raise ValueError("记录不存在")

    def delete(self, rid, key=None):
        mod = self.mod(key)
        before = len(mod["records"])
        snapshot = self._snapshot()
        mod["records"] = [r for r in mod["records"] if r["id"] != rid]
        if len(mod["records"]) == before:
            raise ValueError("记录不存在")
        self._save_or_rollback(snapshot)

    def filter(self, keyword, field_id, key=None):
        rows = self.mod_records(key)
        k = (keyword or "").strip().lower()
        if not k:
            return rows
        ids = ([f["id"] for f in self.mod_fields(key)]
               if field_id in (None, "", "all") else [field_id])
        out = []
        for r in rows:
            for fid in ids:
                if k in str(r["values"].get(fid, "")).lower():
                    out.append(r)
                    break
        return out

    # ---------- 批量导入（两段式：先分类，再按策略落库） ----------
    def import_index(self, key=None):
        """建立「姓名 → [(记录, 身份证号)]」索引，使查重接近 O(1)。"""
        fields = self.mod_fields(key)
        name_f = pick_field(fields, NAME_CANDIDATES)
        id_f = pick_field(fields, ID_CANDIDATES)
        idx = {}
        if not name_f:
            return idx, name_f, id_f
        for r in self.mod(key)["records"]:
            nm = norm_text(r["values"].get(name_f["id"], ""))
            if not nm:
                continue
            idc = norm_id(r["values"].get(id_f["id"], "")) if id_f else ""
            idx.setdefault(nm, []).append((r, idc))
        return idx, name_f, id_f

    def build_import_plan(self, headers, rows, key=None, progress=None, cancel=None, mapping=None):
        """把导入文件分类成「可导入 / 重复 / 失败」，不做任何写入。"""
        fields = self.mod_fields(key)
        if mapping is None:
            mapping = match_headers(headers, fields)[0]
        mapped = set(mapping.keys())
        missing = [f["name"] for f in fields if f.get("required") and f["id"] not in mapped]
        if missing:
            raise ValueError("导入文件缺少必填列：%s" % "、".join(missing))
        if not mapping:
            raise ValueError("文件表头与本表字段完全对不上，请用「下载模板」确认列名。")

        idx, name_f, id_f = self.import_index(key)
        plan = []
        seen = {}      # 姓名 → [(行号, 身份证号)]，用于文件内查重
        total = len(rows)
        for n, (rownum, raw) in enumerate(rows, start=1):
            if cancel is not None and cancel.is_set():
                break
            values = {fid: str(raw.get(col, "") or "") for fid, col in mapping.items()}
            item = {
                "row": rownum,
                "name": values.get(name_f["id"], "") if name_f else "",
                "idcard": values.get(id_f["id"], "") if id_f else "",
                "values": None, "status": "ok", "message": "", "dups": [],
            }
            if not any(str(v).strip() for v in values.values()):
                if progress and n % 25 == 0:
                    progress(n, total)
                continue
            try:
                clean = self.prepare(values, key, lenient=True)
            except ValueError as e:
                item.update(status="fail", message=str(e))
                plan.append(item)
                if progress and n % 25 == 0:
                    progress(n, total)
                continue
            item["values"] = clean

            nm = norm_text(clean.get(name_f["id"], "")) if name_f else ""
            idc = norm_id(clean.get(id_f["id"], "")) if id_f else ""
            hits = []
            for rec, other in (idx.get(nm, []) if nm else []):
                if idc and other and idc != other:
                    continue
                hits.append(rec)
            # 文件内查重：与系统查重同一口径（姓名 + 身份证号，任一方为空时只按姓名）
            dup_of = None
            for prow, pidc in (seen.get(nm, []) if nm else []):
                if idc and pidc and idc != pidc:
                    continue
                dup_of = prow
                break
            if dup_of is not None:
                item.update(status="dupfile", dupfile_of=dup_of,
                            message="与文件第 %d 行是同一人，已跳过" % dup_of)
            elif hits:
                first = hits[0]
                when = (first.get("createdAt") or "").replace("T", " ")[:16]
                item.update(status="dup", dups=[h["id"] for h in hits],
                            message="已录入%s，共 %d 条" % (("（%s）" % when) if when else "", len(hits)))
            else:
                item.update(status="ok", message="可导入")
            if nm and item["status"] in ("ok", "dup"):
                # 系统内已存在的行也登记，后续同人同证的行仍按「文件内重复」处理
                seen.setdefault(nm, []).append((rownum, idc))
            plan.append(item)
            if progress and n % 25 == 0:
                progress(n, total)
        if progress:
            progress(total, total)
        return plan

    def apply_import_plan(self, plan, mapping=None, key=None, mode="skip", reason="", decisions=None,
                          progress=None, cancel=None):
        """按策略落库。mode: skip 跳过 / update 覆盖更新 / add 填原因新增。"""
        mod = self.mod(key)
        records = mod["records"]
        by_id = {r["id"]: r for r in records}
        created_rows = {}
        row_target = {}     # 文件行号 → 该行数据最终写到的记录（新增或覆盖目标）
        present = set((mapping or {}).keys())
        results = []
        counts = {"ok": 0, "updated": 0, "added": 0, "dup": 0, "dupfile": 0, "fail": 0, "cancel": 0}
        reason = (reason or "").strip()
        total = len(plan)
        now_stamp = None
        for n, item in enumerate(plan, start=1):
            if cancel is not None and cancel.is_set():
                counts["cancel"] += 1
                results.append({"row": item["row"], "name": item["name"], "idcard": item["idcard"],
                                "status": item["status"], "action": "未处理", "reason": "",
                                "message": "已停止导入，本行未处理"})
                continue
            out = {"row": item["row"], "name": item["name"], "idcard": item["idcard"],
                   "status": item["status"], "action": "", "reason": "", "message": item["message"]}
            if item["status"] == "fail":
                out["action"] = "失败"
                counts["fail"] += 1
            elif item["status"] in ("dup", "dupfile"):
                act, why = (decisions or {}).get(item["row"], (mode, ""))
                skip_key = "dupfile" if item["status"] == "dupfile" else "dup"
                target = None
                if item["status"] == "dup" and item["dups"]:
                    target = by_id.get(item["dups"][0])
                elif item["status"] == "dupfile":
                    # 回溯到「文件第 N 行」实际写入/更新的记录；只在真的找不到时才算失败
                    target = row_target.get(item.get("dupfile_of")) or created_rows.get(item.get("dupfile_of"))
                if act == "update":
                    if target is None:
                        out["action"] = "跳过重复"
                        out["message"] = "与文件第 %s 行重复，但该行未写入任何记录，无法覆盖，已跳过" % item.get("dupfile_of")
                        counts[skip_key] += 1
                    else:
                        merged = dict(target["values"])
                        # 只写入本行的非空单元格，避免用空值把原记录清空
                        for k, v in item["values"].items():
                            if k in present and str(v).strip():
                                merged[k] = v
                        target["values"] = merged
                        target["updatedAt"] = datetime.now().isoformat(timespec="seconds")
                        target["dupReason"] = "导入覆盖更新"
                        out["action"] = "覆盖更新"
                        out["message"] = ("与文件第 %s 行是同一人，已按本行数据覆盖同一记录（空单元格保留原值）"
                                          % item.get("dupfile_of")
                                          if item["status"] == "dupfile"
                                          else "已用本行数据覆盖已有记录（空单元格保留原值）")
                        row_target[item["row"]] = target
                        counts["updated"] += 1
                elif act == "add":
                    why = (why or "").strip() or reason
                    if not why:
                        out["action"] = "跳过重复"
                        out["message"] = "选择了「填写原因后新增」但未填写原因，已跳过"
                        counts[skip_key] += 1
                    else:
                        now = now_stamp or datetime.now().isoformat(timespec="seconds")
                        now_stamp = now
                        if pick_field(self.mod_fields(key), NOTE_CANDIDATES) is None:
                            self.ensure_note_field(key)   # 只在真的要新增时才补备注列
                        clean = self._merge_reason(dict(item["values"]), why, key)
                        seq = mod.get("nextSeq", 1)
                        records.append({"id": new_record_id(), "seq": seq, "values": clean,
                                        "createdAt": now, "updatedAt": now, "dupReason": why})
                        mod["nextSeq"] = seq + 1
                        by_id[records[-1]["id"]] = records[-1]
                        row_target[item["row"]] = records[-1]
                        out["action"] = "填原因新增"
                        out["reason"] = why
                        out["message"] = "重复但已按原因新增一条（原因已写入备注）"
                        counts["added"] += 1
                else:
                    out["action"] = "跳过重复"
                    out["message"] = (item["message"] if "已跳过" in item["message"]
                                      else item["message"] + "，已跳过")
                    counts[skip_key] += 1
            else:
                now = now_stamp or datetime.now().isoformat(timespec="seconds")
                now_stamp = now
                seq = mod.get("nextSeq", 1)
                records.append({"id": new_record_id(), "seq": seq, "values": dict(item["values"]),
                                "createdAt": now, "updatedAt": now})
                mod["nextSeq"] = seq + 1
                by_id[records[-1]["id"]] = records[-1]
                created_rows[item["row"]] = records[-1]
                row_target[item["row"]] = records[-1]
                out["action"] = "新增"
                out["message"] = "导入成功"
                counts["ok"] += 1
            results.append(out)
            if progress and n % 25 == 0:
                progress(n, total)
        if counts["ok"] or counts["updated"] or counts["added"]:
            self.save()
        if progress:
            progress(max(total - counts["cancel"], 0), total)
        summary = dict(counts)
        summary["total"] = total
        summary["processed"] = total - counts["cancel"]
        return summary, results


# --------------------------------------------------------------------------
# 数据目录迁移
# --------------------------------------------------------------------------
def check_target_dir(target):
    """校验目标目录可用，返回 (ok, 绝对路径, 错误说明)。"""
    target = os.path.abspath(os.path.expanduser((target or "").strip()))
    if not target:
        return False, target, "请填写或选择目标目录。"
    try:
        os.makedirs(target, exist_ok=True)
    except OSError as e:
        return False, target, "无法创建该目录：\n%s\n\n%s" % (target, e)
    if not os.path.isdir(target):
        return False, target, "该路径不是文件夹：\n%s" % target
    try:
        probe = os.path.join(target, ".infoentry_write_test")
        with open(probe, "w", encoding="utf-8") as f:
            f.write("ok")
        os.remove(probe)
    except OSError as e:
        return False, target, "该目录不可写（可能是权限不足、磁盘只读或移动硬盘未连接）：\n%s\n\n%s" % (target, e)
    return True, target, ""


def migrate_data_dir(store, target):
    """把数据文件迁移到新目录，返回 (ok, 说明, 记录数)。失败时原目录不变。"""
    ok, target, err = check_target_dir(target)
    if not ok:
        return False, err, 0
    source = os.path.abspath(get_data_dir())
    if same_path(source, target):
        return False, "目标目录与当前目录相同，无需迁移。", 0

    src_file = store.path
    if not os.path.exists(src_file):
        return False, "当前数据文件不存在：\n%s" % src_file, 0
    try:
        with open(src_file, "r", encoding="utf-8") as f:
            source_data = json.load(f)
    except (OSError, ValueError) as e:
        return False, "读取当前数据文件失败，已取消迁移：\n%s" % e, 0

    # 统计与校验覆盖全部表（含自建表）
    order = store.module_order()
    total = sum(store.count(k) for k in order)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    dst_file = os.path.join(target, "data.json")

    try:
        # 1) 迁移前备份（留在原目录）
        backup = os.path.join(source, "data.before-move-%s.json" % stamp)
        shutil.copy2(src_file, backup)

        # 2) 目标目录已有数据文件时，先备份它，避免覆盖丢失
        if os.path.exists(dst_file):
            shutil.copy2(dst_file, dst_file + ".overwritten-%s" % stamp)

        # 3) 复制到临时文件 → 校验 → 原子替换
        tmp = dst_file + ".tmp"
        shutil.copy2(src_file, tmp)
        with open(tmp, "r", encoding="utf-8") as f:
            probe = json.load(f)
        probe_mods = probe.get("modules") or {}
        probe_total = 0
        probe_order = probe.get("moduleOrder") or list(probe_mods.keys())
        for key in probe_order:
            mod = probe_mods.get(key) or {}
            probe_total += len(mod.get("records") or [])
        for key in probe_mods:
            if key not in probe_order:
                probe_total += len((probe_mods.get(key) or {}).get("records") or [])
        if probe_total != total:
            raise ValueError("校验失败：目标文件记录数 %d 与当前 %d 不一致" % (probe_total, total))
        missing_tables = [k for k in order if k not in probe_mods]
        if missing_tables:
            raise ValueError("校验失败：目标文件缺少 %d 张表（%s）"
                             % (len(missing_tables), "、".join(missing_tables)))
        os.replace(tmp, dst_file)

        # 4) 备份文件与日志一并复制（尽力而为，不阻断迁移）
        for name in ("data.json.bak", "error.log", "app.log"):
            src = os.path.join(source, name)
            if os.path.exists(src):
                try:
                    shutil.copy2(src, os.path.join(target, name))
                except OSError:
                    pass
    except (OSError, ValueError) as e:
        try:
            if os.path.exists(os.path.join(target, "data.json.tmp")):
                os.remove(os.path.join(target, "data.json.tmp"))
        except OSError:
            pass
        return False, "迁移失败，仍使用原目录：\n%s" % e, 0

    # 5) 记录设置并切换运行时目录
    settings = load_settings()
    settings["dataDir"] = target
    try:
        save_settings(settings)
    except OSError as e:
        store.reload(dst_file)
        set_data_dir(target)
        return True, ("数据已迁移到新目录，但「记住目录」写入失败（重启后可能恢复为原目录）：\n%s" % e), total

    set_data_dir(target)
    store.reload(dst_file)
    return True, backup, total


# --------------------------------------------------------------------------
# Excel 写出（多工作表）
# --------------------------------------------------------------------------
def _xml_escape(s):
    out = []
    for ch in str(s):
        if ch == "&":
            out.append("&amp;")
        elif ch == "<":
            out.append("&lt;")
        elif ch == ">":
            out.append("&gt;")
        elif ch == '"':
            out.append("&quot;")
        elif ch == "'":
            out.append("&apos;")
        elif ord(ch) < 0x20 and ch not in "\n\t\r":
            continue
        else:
            out.append(ch)
    return "".join(out)


def _col_name(i):
    s = ""
    while i >= 0:
        s = chr(ord("A") + i % 26) + s
        i = i // 26 - 1
    return s


def _sheet_xml(rows, header=True, widths=None):
    body = []
    for ri, row in enumerate(rows, start=1):
        cells = []
        for ci, val in enumerate(row):
            ref = "%s%d" % (_col_name(ci), ri)
            style = ' s="1"' if (header and ri == 1) else ""
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                cells.append('<c r="%s"%s><v>%s</v></c>' % (ref, style, repr(val)))
            else:
                text = "" if val is None else str(val)
                cells.append('<c r="%s"%s t="inlineStr"><is><t xml:space="preserve">%s</t></is></c>'
                             % (ref, style, _xml_escape(text)))
        ht = ' ht="24" customHeight="1"' if (header and ri == 1) else ""
        body.append('<row r="%d"%s>%s</row>' % (ri, ht, "".join(cells)))

    cols = ""
    if widths:
        cols = "".join('<col min="%d" max="%d" width="%d" customWidth="1"/>' % (i + 1, i + 1, w)
                       for i, w in enumerate(widths))
    last = _col_name(max(len(rows[0]) - 1, 0)) if rows else "A"
    pane = ('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
            if header else "")
    return ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            '<dimension ref="A1:%s%d"/>'
            '<sheetViews><sheetView workbookViewId="0">%s</sheetView></sheetViews>'
            '<sheetFormatPr defaultRowHeight="18"/><cols>%s</cols><sheetData>%s</sheetData>'
            '</worksheet>') % (last, max(len(rows), 1), pane, cols, "".join(body))


XLSX_STYLES = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2">
<font><sz val="11"/><name val="微软雅黑"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="微软雅黑"/></font>
</fonts>
<fills count="3">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF2F6FEB"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
<border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFD9DEE8"/></left><right style="thin"><color rgb="FFD9DEE8"/></right><top style="thin"><color rgb="FFD9DEE8"/></top><bottom style="thin"><color rgb="FFD9DEE8"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2">
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"""


def write_xlsx(path, sheets):
    """sheets: [{"name": str, "rows": [[...]], "header": bool, "widths": [int]}]"""
    count = len(sheets)
    overrides = "".join(
        '<Override PartName="/xl/worksheets/sheet%d.xml" '
        'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' % (i + 1)
        for i in range(count))
    content_types = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                     '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                     '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                     '<Default Extension="xml" ContentType="application/xml"/>'
                     '<Override PartName="/xl/workbook.xml" '
                     'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                     '%s'
                     '<Override PartName="/xl/styles.xml" '
                     'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
                     '</Types>') % overrides

    root_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                 '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                 '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                 '</Relationships>')

    sheet_tags = "".join(
        '<sheet name="%s" sheetId="%d" r:id="rId%d"/>' % (_xml_escape(s.get("name", "Sheet%d" % (i + 1))), i + 1, i + 1)
        for i, s in enumerate(sheets))
    workbook = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                '<sheets>%s</sheets></workbook>') % sheet_tags

    rels = "".join(
        '<Relationship Id="rId%d" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet%d.xml"/>' % (i + 1, i + 1)
        for i in range(count))
    rels += ('<Relationship Id="rId%d" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
             % (count + 1))
    workbook_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                     '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                     '%s</Relationships>') % rels

    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("_rels/.rels", root_rels)
        z.writestr("xl/workbook.xml", workbook)
        z.writestr("xl/_rels/workbook.xml.rels", workbook_rels)
        z.writestr("xl/styles.xml", XLSX_STYLES)
        for i, s in enumerate(sheets):
            z.writestr("xl/worksheets/sheet%d.xml" % (i + 1),
                       _sheet_xml(s.get("rows") or [[]], s.get("header", True), s.get("widths")))


def auto_widths(rows, names):
    widths = []
    for i, name in enumerate(names):
        w = max(10, min(46, len(name) * 2 + 4))
        for row in rows[:200]:
            if i < len(row):
                w = max(w, min(46, len(str(row[i])) + 4))
        widths.append(w)
    return widths


def csv_cell_text(value):
    """导出用单元格文本：以公式引导符开头时加 ' 前缀。

    Excel/WPS 打开 CSV 时，`=`、`+`、`-`、`@` 开头的单元格会被当成公式执行
    （`=cmd|' /C calc'!A0`、`=HYPERLINK(...)` 等）。只在导出时加前缀，
    data.json 里的原值一个字节都不改。
    """
    text = "" if value is None else str(value)
    if text[:1] and text[0] in "=+-@\t\r":
        return "'" + text
    return text


def export_csv(path, fields, records):
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow([csv_cell_text(fd["name"]) for fd in fields])
        for r in records:
            w.writerow([csv_cell_text(r["values"].get(fd["id"], "")) for fd in fields])


def export_xlsx(path, fields, records):
    names = [f["name"] for f in fields]
    rows = [names]
    for r in records:
        rows.append([r["values"].get(f["id"], "") for f in fields])
    write_xlsx(path, [{"name": "数据", "rows": rows, "header": True,
                       "widths": auto_widths(rows[1:], names)}])


def build_template(path, fields, module_name):
    names = ["字段名称", "类型", "是否必填", "填写说明"]
    explain = [names]
    for f in fields:
        hint = ""
        if f["type"] == "select":
            hint = "只能填：" + "、".join(f.get("options") or []) if f.get("options") else "按约定填写"
        elif f["type"] == "date":
            hint = "日期，如 2024-01-31"
        elif f["type"] == "number":
            hint = "只能填数字，可带小数点"
        elif f["type"] == "textarea":
            hint = "可填写多行文字"
        explain.append([f["name"], TYPE_LABEL.get(f["type"], "单行文本"),
                        "是" if f.get("required") else "否", hint])
    explain.append([])
    explain.append(["说明", "", "", "第 1 行为表头，请勿修改列名；从第 2 行开始逐行填写；"
                                     "姓名+身份证号相同视为重复，导入时可选择跳过、覆盖更新或填原因新增。"])
    explain.append(["说明", "", "", "也可以直接导入学校原有台账：程序会自动跳过合并的大标题行、"
                                     "去掉「序号」列，并忽略表尾的合计/备注行。"])
    rows = [[f["name"] for f in fields]]
    write_xlsx(path, [
        {"name": "录入数据", "rows": rows, "header": True,
         "widths": auto_widths([], [f["name"] for f in fields])},
        {"name": "填写说明", "rows": explain, "header": True, "widths": [18, 14, 12, 60]},
    ])


# --------------------------------------------------------------------------
# Excel / CSV 读取
# --------------------------------------------------------------------------
def _col_index(ref):
    letters = "".join(ch for ch in ref if ch.isalpha())
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch.upper()) - ord("A") + 1)
    return max(idx - 1, 0)


XNS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def read_xlsx(path, fields=None):
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        shared = []
        if "xl/sharedStrings.xml" in names:
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall(XNS + "si"):
                shared.append("".join(t.text or "" for t in si.iter(XNS + "t")))
        sheets = sorted(n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
        if not sheets:
            raise ValueError("这不是有效的 Excel 文件")
        root = ET.fromstring(z.read(sheets[0]))
        table = []
        for row in root.iter(XNS + "row"):
            cells = {}
            seq = 0
            for c in row.findall(XNS + "c"):
                ref = c.get("r")
                ci = _col_index(ref) if ref else seq
                seq = ci + 1
                t = c.get("t")
                v = c.find(XNS + "v")
                is_node = c.find(XNS + "is")
                if t == "inlineStr" and is_node is not None:
                    val = "".join(x.text or "" for x in is_node.iter(XNS + "t"))
                elif t == "s" and v is not None:
                    try:
                        val = shared[int(v.text or 0)]
                    except (ValueError, IndexError):
                        val = ""
                elif t == "d" and v is not None:
                    val = (v.text or "")[:10]
                elif v is not None:
                    val = v.text or ""
                else:
                    val = ""
                cells[ci] = val
            width = max(cells) + 1 if cells else 0
            table.append([cells.get(i, "") for i in range(width)])
    return _table_to_rows(table, fields)


def read_csv_file(path, fields=None):
    raw = None
    for enc in ("utf-8-sig", "gbk", "utf-8"):
        try:
            with open(path, "r", encoding=enc, newline="") as f:
                raw = list(csv.reader(f))
            break
        except UnicodeDecodeError:
            continue
    if raw is None:
        raise ValueError("无法识别文件编码，请另存为 UTF-8 或 GBK 的 CSV")
    return _table_to_rows(raw, fields)


def _table_to_rows(table, fields=None):
    """把二维表转换成 (表头, [(行号, {列名: 值})])。

    实际台账常带一行合并的大标题、双行表头或表尾的「合计/备注」行，
    这里按「表头归一化」在前 8 行里找出真正的表头行，并丢掉明显不是数据的行，
    避免脏表头或括号说明（元、本科/专科…）导致整列落空。
    """
    if not table:
        raise ValueError("文件内容为空")
    wanted = set()
    for f in (fields or ()):
        wanted |= field_keys(f)

    def cells_of(row):
        return [str(c or "").strip() for c in row]

    def score(row):
        vals = [c for c in cells_of(row) if c]
        hit = sum(1 for c in vals if header_key(c) in wanted)
        return hit, len(vals)

    # 在前 8 行里挑最像表头的一行：优先与当前字段（含别名）匹配的单元格最多
    head_idx, best = 0, (-1, -1)
    for i, row in enumerate(table[:8]):
        hit, count = score(row)
        if wanted:
            rank = (hit, count if hit else -1)
        else:
            rank = (count if count >= 2 else -1, count)
        if rank > best:
            best, head_idx = rank, i
    if best[0] <= 0 and not wanted:
        head_idx = 0

    headers = cells_of(table[head_idx])
    while headers and not headers[-1]:
        headers.pop()
    if not headers or sum(1 for h in headers if h) < 2:
        raise ValueError("没有找到表头行（需要至少 2 列列名）")
    # 去掉纯序号列（表头为「序号」且系统另有自动序号）
    keep = [i for i, h in enumerate(headers) if h and header_key(h) not in ("序号", "no", "编号")]
    headers = [headers[i] for i in keep]
    # 同名表头去重，避免同名列互相覆盖导致「整列落空」
    seen_names = {}
    uniq = []
    for h in headers:
        if h in seen_names:
            seen_names[h] += 1
            uniq.append("%s(%d)" % (h, seen_names[h]))
        else:
            seen_names[h] = 1
            uniq.append(h)
    headers = uniq

    dirty = re.compile(r"^(合计|小计|总计|备注|说明|注[:：]|填表|审核|制表|负责人)")
    rows = []
    for i, raw in enumerate(table[head_idx + 1:], start=head_idx + 2):
        vals = cells_of(raw)
        item = {}
        for pos, j in enumerate(keep):
            item[headers[pos]] = vals[j] if j < len(vals) else ""
        filled = [v for v in item.values() if v]
        if not filled:
            continue
        all_vals = [v for v in vals if v]
        # 表尾合计/备注/制表行：整行第一个非空单元格就是这些关键字（含被忽略的序号列）
        if all_vals and len(all_vals) <= 3 and dirty.match(all_vals[0]):
            continue
        # 序号列被忽略时，数据区第一个单元格是关键字也视为表尾行
        first_vals = [vals[j] for j in keep if j < len(vals) and vals[j]]
        if first_vals and dirty.match(first_vals[0]) and len(first_vals) <= 3:
            continue
        if len(filled) <= 2 and all(dirty.match(v) for v in filled):
            continue
        rows.append((i, item))
    return headers, rows


def read_import_file(path, fields=None):
    if path.lower().endswith(".csv"):
        return read_csv_file(path, fields)
    return read_xlsx(path, fields)


# --------------------------------------------------------------------------
# 通用 UI 部件与主题
# --------------------------------------------------------------------------
_NAMED_FONTS = []


def setup_named_fonts(root):
    """注册具名字体；样式里只引用字体名，不写 (family, size) 元组。"""
    import tkinter.font as tkfont
    try:
        families = set(tkfont.families(root))
    except Exception:
        families = set()
    global FONT_FAMILY
    for name in ("Microsoft YaHei UI", "Microsoft YaHei", "SimHei", "PingFang SC",
                 "Noto Sans CJK SC", "WenQuanYi Micro Hei", "DejaVu Sans"):
        if name in families:
            FONT_FAMILY = name
            break
    else:
        FONT_FAMILY = "TkDefaultFont"
    mono = next((f for f in ("Consolas", "Courier New", "DejaVu Sans Mono") if f in families),
                FONT_FAMILY)
    spec = (("Headline", FONT_FAMILY, 15, "bold"),
            ("Title", FONT_FAMILY, 12, "bold"),
            ("Body", FONT_FAMILY, 10, "normal"),
            ("BodyBold", FONT_FAMILY, 10, "bold"),
            ("Small", FONT_FAMILY, 9, "normal"),
            ("SmallBold", FONT_FAMILY, 9, "bold"),
            ("Micro", FONT_FAMILY, 8, "normal"),
            ("Stat", FONT_FAMILY, 18, "bold"),
            ("Icon", FONT_FAMILY, 17, "bold"),
            ("Mono", mono, 9, "normal"))
    for name, family, size, weight in spec:
        try:
            _NAMED_FONTS.append(tkfont.Font(root, name=name, family=family,
                                            size=size, weight=weight))
        except Exception:
            pass
    return FONT_FAMILY


class ScrollFrame(ttk.Frame):
    def __init__(self, master, **kw):
        width = kw.pop("width", 520)
        height = kw.pop("height", 400)
        super().__init__(master, **kw)
        self.canvas = tk.Canvas(self, borderwidth=0, highlightthickness=0, bg=SURFACE,
                                width=width, height=height)
        self.vsb = ttk.Scrollbar(self, orient="vertical", command=self.canvas.yview)
        self.canvas.configure(yscrollcommand=self.vsb.set)
        self.inner = ttk.Frame(self.canvas, style="Card.TFrame")
        self._win = self.canvas.create_window((0, 0), window=self.inner, anchor="nw")
        self.canvas.pack(side="left", fill="both", expand=True)
        self._sb_visible = False
        self.inner.bind("<Configure>", self._on_inner)
        self.canvas.bind("<Configure>", self._on_canvas)
        self.canvas.bind("<Enter>", lambda e: self._bind_wheel())
        self.canvas.bind("<Leave>", lambda e: self._unbind_wheel())

    def _sync_scrollbar(self):
        need = self.inner.winfo_reqheight() > self.canvas.winfo_height() + 1
        if need and not self._sb_visible:
            self.vsb.pack(side="right", fill="y")
            self._sb_visible = True
        elif not need and self._sb_visible:
            self.vsb.pack_forget()
            self._sb_visible = False

    def _on_inner(self, _event=None):
        self.canvas.configure(scrollregion=self.canvas.bbox("all"))
        self._sync_scrollbar()

    def _on_canvas(self, event):
        self.canvas.itemconfigure(self._win, width=event.width)
        self._sync_scrollbar()

    def _bind_wheel(self):
        self.canvas.bind_all("<MouseWheel>", self._wheel)
        self.canvas.bind_all("<Button-4>", lambda e: self.canvas.yview_scroll(-1, "units"))
        self.canvas.bind_all("<Button-5>", lambda e: self.canvas.yview_scroll(1, "units"))

    def _unbind_wheel(self):
        self.canvas.unbind_all("<MouseWheel>")
        self.canvas.unbind_all("<Button-4>")
        self.canvas.unbind_all("<Button-5>")

    def _wheel(self, event):
        self.canvas.yview_scroll(-1 if event.delta > 0 else 1, "units")


def center_window(win, parent=None):
    win.update_idletasks()
    w, h = win.winfo_width(), win.winfo_height()
    if parent is not None and parent.winfo_ismapped():
        x = parent.winfo_rootx() + (parent.winfo_width() - w) // 2
        y = parent.winfo_rooty() + max((parent.winfo_height() - h) // 3, 20)
    else:
        x = (win.winfo_screenwidth() - w) // 2
        y = (win.winfo_screenheight() - h) // 3
    win.geometry("+%d+%d" % (max(x, 0), max(y, 0)))


def preview_text(store, rec, fields, limit=3):
    parts = []
    for f in fields:
        if len(parts) >= limit:
            break
        v = rec["values"].get(f["id"], "")
        if v:
            parts.append("%s：%s" % (f["name"], v))
    return "；".join(parts)


BANNER_COLORS = {
    "info": (PRIMARY_TINT, PRIMARY_BORDER, PRIMARY),
    "success": (SUCCESS_BG, SUCCESS_BORDER, SUCCESS),
    "warn": (WARNING_BG, WARNING_BORDER, WARNING),
    "error": (DANGER_BG, DANGER_BORDER, DANGER),
}


def banner(parent, kind, text, wraplength=760):
    """提示条：左侧 3px 色条 + 浅底 + 1px 边，全程序统一。"""
    bg, border, fg = BANNER_COLORS.get(kind, BANNER_COLORS["info"])
    outer = tk.Frame(parent, bg=bg, highlightbackground=border, highlightthickness=1)
    tk.Frame(outer, bg=fg, width=3).pack(side="left", fill="y")
    tk.Label(outer, text=text, bg=bg, fg=TEXT, font="Small", justify="left", anchor="w",
             padx=px(10), pady=px(6), wraplength=wraplength).pack(
        side="left", fill="both", expand=True)
    return outer


class BannerBox(tk.Frame):
    """可反复替换内容的提示条容器。"""

    def __init__(self, master, wraplength=760, bg=SURFACE):
        super().__init__(master, bg=bg)
        self.wraplength = wraplength
        self._current = None

    def show(self, kind, text):
        self.clear()
        self._current = banner(self, kind, text, self.wraplength)
        self._current.pack(fill="x")

    def clear(self):
        if self._current is not None:
            self._current.destroy()
            self._current = None


def section_line(parent, text, extra=""):
    """分组标题：12px 加粗 + 右侧细线。"""
    row = tk.Frame(parent, bg=SURFACE)
    row.columnconfigure(1, weight=1)
    tk.Label(row, text=text, bg=SURFACE, fg=TEXT, font="SmallBold").grid(row=0, column=0, sticky="w")
    tk.Frame(row, bg=BORDER, height=1).grid(row=0, column=1, sticky="ew", padx=(px(8), px(8)))
    if extra:
        tk.Label(row, text=extra, bg=SURFACE, fg=TEXT_3, font="Micro").grid(row=0, column=2, sticky="e")
    return row


class CheckBox(tk.Frame):
    """自绘复选框：选中为主色底 + 白色对勾，未选中为 1px 灰边。"""

    def __init__(self, master, variable, text="", command=None, bg=SURFACE):
        super().__init__(master, bg=bg)
        self.variable = variable
        self.command = command
        self.bg = bg
        self.box = tk.Canvas(self, width=px(16), height=px(16), bg=bg, highlightthickness=0,
                             cursor="hand2")
        self.box.pack(side="left")
        self.label = None
        if text:
            self.label = tk.Label(self, text=text, bg=bg, fg=TEXT, font="Small", cursor="hand2")
            self.label.pack(side="left", padx=(px(6), 0))
        self.box.bind("<Button-1>", self._toggle)
        if self.label is not None:
            self.label.bind("<Button-1>", self._toggle)
        self.variable.trace_add("write", lambda *_: self.redraw())
        self.redraw()

    def _toggle(self, _event=None):
        self.variable.set(not bool(self.variable.get()))
        if self.command:
            self.command()

    def redraw(self):
        self.box.delete("all")
        active = bool(self.variable.get())
        self.box.create_rectangle(1, 1, px(15), px(15),
                                  outline=PRIMARY if active else BORDER_STRONG,
                                  fill=PRIMARY if active else SURFACE, width=1)
        if active:
            self.box.create_line(px(4), px(8), px(7), px(12), px(13), px(4),
                                 fill=SURFACE, width=2)


def with_placeholder(entry, hint):
    label = tk.Label(entry.master, text=hint, bg=SURFACE, fg=TEXT_3, font="Small")

    def show():
        if not entry.get():
            label.place(in_=entry, x=px(10), y=px(7))

    def hide(_=None):
        label.place_forget()

    entry.bind("<FocusIn>", hide, add="+")
    entry.bind("<FocusOut>", lambda e: show(), add="+")
    entry.bind("<KeyRelease>", lambda e: hide() if entry.get() else show(), add="+")
    entry.after(50, show)
    return label


class ConfirmDialog(tk.Toplevel):
    """自绘确认弹窗；危险操作用红底主按钮，默认焦点在「取消」。"""

    def __init__(self, parent, title, message, ok_text="确定", danger=False,
                 cancel_text="取消", width=440):
        super().__init__(parent)
        self.result = False
        self.title(title)
        self.configure(bg=SURFACE)
        self.transient(parent)
        self.resizable(False, False)
        body = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(18), px(20), px(8)))
        body.pack(fill="both", expand=True)
        ttk.Label(body, text=title, style="Title.TLabel").pack(anchor="w")
        ttk.Label(body, text=message, style="Hint.TLabel", justify="left",
                  wraplength=px(width) - px(60)).pack(anchor="w", pady=(px(10), 0))
        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(12), px(20), px(14)))
        foot.pack(fill="x")
        ok = ttk.Button(foot, text=ok_text, style="DangerSolid.TButton" if danger else "Primary.TButton",
                        command=self._yes)
        ok.pack(side="right")
        cancel = ttk.Button(foot, text=cancel_text, style="Secondary.TButton", command=self._no)
        cancel.pack(side="right", padx=(0, px(8)))
        self.bind("<Escape>", lambda e: self._no())
        self.bind("<Return>", lambda e: self._no() if danger else self._yes())
        self.update_idletasks()          # 文案多行时先排版，否则高度偏小、按钮被裁掉
        self.geometry("%dx%d" % (px(width), self.winfo_reqheight()))
        center_window(self, parent)
        self.grab_set()
        self.after(80, cancel.focus_set)

    def _yes(self):
        self.result = True
        self.grab_release()
        self.destroy()

    def _no(self):
        self.result = False
        self.grab_release()
        self.destroy()

    @classmethod
    def ask(cls, parent, title, message, ok_text="确定", danger=False, width=440,
            cancel_text="取消"):
        dlg = cls(parent, title, message, ok_text=ok_text, danger=danger, width=width,
                  cancel_text=cancel_text)
        parent.wait_window(dlg)
        return dlg.result


class EmptyState(tk.Frame):
    """主表格空状态：结论 + 说明 + 可点按钮，居中偏上。"""

    def __init__(self, master, on_add, on_import, on_clear):
        super().__init__(master, bg=SURFACE)
        self.on_add = on_add
        self.on_import = on_import
        self.on_clear = on_clear
        self.title = tk.Label(self, text="", bg=SURFACE, fg=TEXT, font="Title")
        self.title.pack()
        self.desc = tk.Label(self, text="", bg=SURFACE, fg=TEXT_3, font="Small", justify="center")
        self.desc.pack(pady=(px(6), 0))
        self.actions = tk.Frame(self, bg=SURFACE)
        self.actions.pack(pady=(px(16), 0))
        self._kind = ""

    def show(self, kind, title, desc):
        if self._kind != kind:
            for child in self.actions.winfo_children():
                child.destroy()
            if kind == "empty":
                ttk.Button(self.actions, text="＋ 新增记录", style="Primary.TButton",
                           command=self.on_add).pack(side="left")
                ttk.Button(self.actions, text="导入 Excel", style="Secondary.TButton",
                           command=self.on_import).pack(side="left", padx=(px(8), 0))
            else:
                ttk.Button(self.actions, text="清空搜索", style="Secondary.TButton",
                           command=self.on_clear).pack(side="left")
            self._kind = kind
        self.title.configure(text=title)
        self.desc.configure(text=desc)
        self.place(relx=0.5, rely=0.42, anchor="center")
        self.lift()

    def hide(self):
        self.place_forget()


def column_layout(field, index, total):
    """按字段类型给列宽与对齐（不按字段名写死）。"""
    name = field["name"]
    ftype = field["type"]
    key = header_key(name)
    if name in NAME_CANDIDATES:
        width, anchor = 96, "w"
    elif name in ID_CANDIDATES:
        width, anchor = 150, "w"
    elif key in ("学号", "学籍号"):
        width, anchor = 120, "e"
    elif ftype == "date":
        width, anchor = 110, "center"
    elif ftype == "number":
        width, anchor = 120, "e"
    elif ftype == "select":
        width, anchor = 120, "center"
    elif ftype == "textarea":
        width, anchor = 220, "w"
    else:
        width, anchor = 160, "w"
    return width, anchor, index == total - 1


class TabBar(tk.Frame):
    """下划线页签 + 记录数徽标；超过 6 个可横向滚动，右侧固定操作不滚动。"""

    def __init__(self, master, on_select, on_new, on_tables, on_fields, on_settings):
        super().__init__(master, bg=SURFACE, height=px(47))
        self.pack_propagate(False)
        self.on_select = on_select
        self._tabs = {}
        self.columnconfigure(0, weight=1)
        self.rowconfigure(0, weight=1)
        self._canvas = tk.Canvas(self, bg=SURFACE, highlightthickness=0, height=px(47))
        self._canvas.grid(row=0, column=0, sticky="nsew")
        self._inner = tk.Frame(self._canvas, bg=SURFACE)
        self._win = self._canvas.create_window((0, 0), window=self._inner, anchor="nw")
        self._inner.bind("<Configure>", self._on_inner)
        self._canvas.bind("<Configure>", lambda e: self._canvas.itemconfigure(self._win, height=e.height))
        self._canvas.bind("<Shift-MouseWheel>", self._wheel)
        self._canvas.bind("<Button-4>", self._wheel)
        self._canvas.bind("<Button-5>", self._wheel)

        nav = tk.Frame(self, bg=SURFACE)
        nav.grid(row=0, column=1, sticky="e")
        self.nav_left = ttk.Button(nav, text="←", style="Mini.TButton", width=2,
                                   command=lambda: self._canvas.xview_scroll(-3, "units"))
        self.nav_right = ttk.Button(nav, text="→", style="Mini.TButton", width=2,
                                    command=lambda: self._canvas.xview_scroll(3, "units"))
        self._nav_frame = nav
        nav.grid_remove()

        right = tk.Frame(self, bg=SURFACE)
        right.grid(row=0, column=2, sticky="e", padx=(0, px(12)))
        ttk.Button(right, text="＋ 新建表", style="GhostPrimary.TButton",
                   command=on_new).pack(side="left", pady=px(9), padx=(0, px(4)))
        ttk.Button(right, text="表管理", style="Ghost.TButton",
                   command=on_tables).pack(side="left", pady=px(9))
        ttk.Button(right, text="字段管理", style="Ghost.TButton",
                   command=on_fields).pack(side="left", pady=px(9))
        ttk.Button(right, text="设置", style="Ghost.TButton",
                   command=on_settings).pack(side="left", pady=px(9))
        # 页签区底边线通栏
        tk.Frame(self, bg=BORDER, height=1).place(relx=0, rely=1.0, relwidth=1, y=-1)


    def _on_inner(self, _event=None):
        self._canvas.configure(scrollregion=self._canvas.bbox("all"))
        self._update_nav()

    def _update_nav(self):
        try:
            need = self._inner.winfo_reqwidth() > self._canvas.winfo_width() + 1
        except Exception:
            need = False
        if need and not self._nav_frame.winfo_ismapped():
            self.nav_left.pack(side="left", padx=(0, px(4)))
            self.nav_right.pack(side="left")
            self._nav_frame.grid()
        elif not need and self._nav_frame.winfo_ismapped():
            self._nav_frame.grid_remove()

    def _wheel(self, event):
        delta = getattr(event, "delta", 0)
        step = -1 if getattr(event, "num", None) == 4 or delta > 0 else 1
        self._canvas.xview_scroll(step, "units")

    def rebuild(self, items, active):
        for child in self._inner.winfo_children():
            child.destroy()
        self._tabs = {}
        for key, label, count in items:
            self._make_tab(key, label, count, key == active)
        self.update_idletasks()
        self._canvas.configure(scrollregion=self._canvas.bbox("all"))
        self._update_nav()

    def _make_tab(self, key, label, count, active):
        bg = TAB_ACTIVE_BG if active else SURFACE
        holder = tk.Frame(self._inner, bg=bg)
        holder.pack(side="left", fill="y")
        line = tk.Frame(holder, bg=PRIMARY if active else SURFACE, height=2)
        line.pack(side="bottom", fill="x")
        content = tk.Frame(holder, bg=bg)
        content.pack(side="top", fill="both", expand=True, padx=px(12), pady=(px(13), px(13)))
        inner = tk.Frame(content, bg=bg)
        inner.pack(expand=True)
        name = tk.Label(inner, text=label, bg=bg, fg=TEXT if active else TEXT_2,
                        font="BodyBold" if active else "Body")
        name.pack(side="left")
        badge = tk.Label(inner, text=str(count), bg=TAB_BADGE_ON if active else TAB_BADGE_BG,
                         fg=PRIMARY if active else TEXT_3, font="Micro", padx=px(6))
        badge.pack(side="left", padx=(px(6), 0))
        self._tabs[key] = (holder, content, inner, name, badge, active)

        def enter(_e):
            if not active:
                for w in (holder, content, inner):
                    w.configure(bg=HOVER_SOFT)
                name.configure(bg=HOVER_SOFT)
                badge.configure(bg=HOVER_SOFT)

        def leave(_e):
            if not active:
                for w in (holder, content, inner):
                    w.configure(bg=SURFACE)
                name.configure(bg=SURFACE)
                badge.configure(bg=TAB_BADGE_BG)

        for w in (holder, content, inner, name, badge):
            w.bind("<Button-1>", lambda e, k=key: self.on_select(k))
            w.bind("<Enter>", enter)
            w.bind("<Leave>", leave)


class StepBar(tk.Frame):
    """导入向导步骤条：已完成 ✓ / 进行中数字 / 未开始。"""

    def __init__(self, master, titles):
        super().__init__(master, bg=SURFACE, height=px(52))
        self.pack_propagate(False)
        self.titles = titles
        self.boxes = []
        self.labels = []
        row = tk.Frame(self, bg=SURFACE)
        row.place(relx=0.5, rely=0.5, anchor="center")
        for i, title in enumerate(titles):
            if i:
                tk.Frame(row, bg=BORDER, height=1, width=px(40)).pack(side="left", padx=px(8))
            box = tk.Frame(row, bg=SURFACE, width=px(22), height=px(22),
                           highlightthickness=1, highlightbackground=BORDER_STRONG)
            box.pack(side="left")
            box.pack_propagate(False)
            num = tk.Label(box, text=str(i + 1), bg=SURFACE, fg=TEXT_3, font="SmallBold")
            num.place(relx=0.5, rely=0.5, anchor="center")
            lab = tk.Label(row, text=title, bg=SURFACE, fg=TEXT_3, font="Small")
            lab.pack(side="left", padx=(px(8), 0))
            self.boxes.append((box, num))
            self.labels.append(lab)

    def set_step(self, current):
        for i, (box, num) in enumerate(self.boxes):
            n = i + 1
            if n < current:
                box.configure(bg=PRIMARY, highlightbackground=PRIMARY)
                num.configure(text="✓", bg=PRIMARY, fg=SURFACE, font="SmallBold")
                self.labels[i].configure(fg=TEXT_2)
            elif n == current:
                box.configure(bg=SURFACE, highlightthickness=2, highlightbackground=PRIMARY)
                num.configure(text=str(n), bg=SURFACE, fg=PRIMARY, font="SmallBold")
                self.labels[i].configure(fg=TEXT, font="SmallBold")
            else:
                box.configure(bg=SURFACE, highlightthickness=1, highlightbackground=BORDER_STRONG)
                num.configure(text=str(n), bg=SURFACE, fg=TEXT_3, font="SmallBold")
                self.labels[i].configure(fg=TEXT_3, font="Small")


# --------------------------------------------------------------------------
# 查重提示窗口
# --------------------------------------------------------------------------
class DuplicateDialog(tk.Toplevel):
    """提示「已录入」，展示已有记录，并要求填写重复录入原因。"""

    def __init__(self, parent, store, matches, fields, on_confirm):
        super().__init__(parent)
        self.store = store
        self.on_confirm = on_confirm
        self.title("该人员已录入")
        self.configure(bg=SURFACE)
        self.transient(parent)
        self.resizable(False, False)

        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(8)))
        head.pack(fill="x")
        ttk.Label(head, text="该人员已录入（%s）" % store.label(store.active),
                  style="Title.TLabel").pack(anchor="w")
        box = BannerBox(head, wraplength=px(540))
        box.pack(fill="x", pady=(px(10), 0))
        box.show("warn", "查重依据：姓名与身份证号（任一方为空时按姓名）。确需重复录入时，"
                         "请在下方写清原因，原因会写入备注。")

        shown = fields[:5]
        cols = [f["id"] for f in shown]
        table_wrap = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(6), px(20), 0))
        table_wrap.pack(fill="x")
        tree = ttk.Treeview(table_wrap, columns=cols, show="headings",
                            height=min(5, max(1, len(matches))), selectmode="none")
        for f in shown:
            tree.heading(f["id"], text=f["name"], anchor="w")
            tree.column(f["id"], width=max(px(80), min(px(170), len(f["name"]) * 14 + px(40))),
                        anchor="w")
        for r in matches:
            tree.insert("", "end", values=[r["values"].get(f["id"], "") for f in shown])
        sb = ttk.Scrollbar(table_wrap, orient="vertical", command=tree.yview)
        tree.configure(yscrollcommand=sb.set)
        tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")

        body = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(10), px(20), px(4)))
        body.pack(fill="both", expand=True)
        ttk.Label(body, text="重复录入原因 ＊", style="Field.TLabel").pack(anchor="w")
        wrap = tk.Frame(body, bg=SURFACE, highlightbackground=BORDER_STRONG, highlightthickness=1)
        wrap.pack(fill="x", pady=(px(6), 0))
        self.reason = tk.Text(wrap, height=4, wrap="word", font="Body", bd=0, highlightthickness=0,
                              bg=SURFACE, fg=TEXT, padx=px(8), pady=px(6), insertbackground=TEXT)
        self.reason.pack(fill="x")
        self.error_label = tk.Label(body, text="", bg=SURFACE, fg=DANGER, font="Micro")
        self.error_label.pack(anchor="w", pady=(px(4), 0))

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        ttk.Button(foot, text="仍然录入", style="Primary.TButton",
                   command=self.confirm).pack(side="right")
        ttk.Button(foot, text="取消", style="Secondary.TButton",
                   command=self.destroy).pack(side="right", padx=(0, px(8)))

        self.bind("<Escape>", lambda e: self.destroy())
        self.geometry("%dx%d" % (px(620), px(470)))
        center_window(self, parent)
        self.grab_set()
        self.after(120, self.reason.focus_set)

    def confirm(self):
        reason = self.reason.get("1.0", "end-1c").strip()
        if not reason:
            self.reason.master.configure(highlightbackground=DANGER)
            self.error_label.configure(text="请填写重复录入原因（会写入备注），否则无法保存。")
            self.reason.focus_set()
            return
        self.grab_release()
        self.destroy()
        self.on_confirm(reason)


# --------------------------------------------------------------------------
# 记录编辑窗口
# --------------------------------------------------------------------------
class RecordDialog(tk.Toplevel):
    def __init__(self, app, record=None):
        super().__init__(app.root)
        self.app = app
        self.store = app.store
        self.record = record
        self.fields = list(self.store.mod_fields())
        self.widgets = {}
        self.cells = {}
        self.error_labels = {}
        self._closed = False
        self._initial = None
        title = "编辑记录 · " if record else "新增记录 · "
        self.title(title + self.store.label(self.store.active))
        self.configure(bg=SURFACE)
        self.resizable(False, True)
        self.transient(app.root)
        self.protocol("WM_DELETE_WINDOW", self._try_close)

        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(8)))
        head.pack(fill="x")
        ttk.Label(head, text=("编辑记录" if record else "新增记录"), style="Title.TLabel").pack(anchor="w")
        ttk.Label(head, text="%s　·　带 ＊ 的为必填项；姓名与身份证号会用于查重。"
                            % self.store.label(self.store.active),
                  style="Hint.TLabel").pack(anchor="w", pady=(px(4), 0))
        self.banner_box = BannerBox(head, wraplength=px(660))
        self.banner_box.pack(fill="x", pady=(px(8), 0))

        body_height = min(px(560), px(120) + px(96) * max(1, len(self.fields) // 2 + 1),
                          int(self.winfo_screenheight() * 0.62))
        body = ScrollFrame(self, height=body_height, width=px(720))
        body.pack(fill="both", expand=True)
        form = ttk.Frame(body.inner, style="Card.TFrame", padding=(px(20), px(8), px(20), px(10)))
        form.pack(fill="both", expand=True)
        form.columnconfigure(0, weight=1, uniform="col")
        form.columnconfigure(1, weight=1, uniform="col")

        row = 0
        col_pos = 0
        for i, f in enumerate(self.fields):
            if i and i % 8 == 0:
                if col_pos:
                    row += 1
                    col_pos = 0
                tk.Frame(form, bg=BORDER, height=1).grid(
                    row=row, column=0, columnspan=2, sticky="ew", pady=(px(16), px(4)))
                row += 1
            wide = f["type"] == "textarea"
            col = 0 if wide else col_pos
            cell = ttk.Frame(form, style="Card.TFrame")
            cell.grid(row=row, column=col, columnspan=2 if wide else 1, sticky="ew",
                      padx=(0, px(16)) if col == 0 and not wide else (px(16), 0) if col == 1 else 0,
                      pady=(px(14), 0))
            cell.columnconfigure(0, weight=1)
            label_row = tk.Frame(cell, bg=SURFACE)
            label_row.grid(row=0, column=0, sticky="w")
            tk.Label(label_row, text=f["name"], bg=SURFACE, fg=TEXT_2, font="Small").pack(side="left")
            if f.get("required"):
                tk.Label(label_row, text="＊", bg=SURFACE, fg=DANGER, font="Small").pack(side="left")
            widget, wrap = self._make_widget(cell, f)
            (wrap or widget).grid(row=1, column=0, sticky="ew", pady=(px(5), 0))
            err = tk.Label(cell, text="", bg=SURFACE, fg=DANGER, font="Micro", anchor="w")
            err.grid(row=2, column=0, sticky="w", pady=(px(3), 0))
            helper = ""
            if f["type"] == "date":
                helper = "格式 2024-01-31"
            elif f["type"] == "number":
                helper = "只能填数字，可带小数点"
            elif f["type"] == "select" and f.get("options"):
                helper = "可选：" + "、".join(f["options"])
            tk.Label(cell, text=helper, bg=SURFACE, fg=TEXT_3, font="Micro", anchor="w").grid(
                row=3, column=0, sticky="w")
            self.widgets[f["id"]] = widget
            self.cells[f["id"]] = wrap or widget
            self.error_labels[f["id"]] = err
            if wide:
                row += 1
                col_pos = 0
            elif col_pos == 1:
                row += 1
                col_pos = 0
            else:
                col_pos = 1

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(12), px(20), px(14)))
        foot.pack(fill="x")
        tk.Label(foot, text="Enter 保存 · Esc 取消", bg=SUBTLE, fg=TEXT_3, font="Micro").pack(side="left")
        ttk.Button(foot, text="保存", style="Primary.TButton",
                   command=self.save).pack(side="right")
        ttk.Button(foot, text="保存并继续新增", style="Secondary.TButton",
                   command=lambda: self.save(again=True)).pack(side="right", padx=(0, px(8)))
        ttk.Button(foot, text="取消", style="Secondary.TButton",
                   command=self._try_close).pack(side="right", padx=(0, px(8)))

        self.bind("<Escape>", lambda e: self._try_close())
        center_window(self, app.root)
        self.grab_set()
        self._initial = self._snapshot()
        first = next(iter(self.widgets.values()), None)
        if first is not None:
            self.after(80, first.focus_set)

    def _make_widget(self, parent, f):
        value = "" if not self.record else self.record["values"].get(f["id"], "")
        if f["type"] == "textarea":
            wrap = tk.Frame(parent, bg=SURFACE, highlightbackground=BORDER_STRONG, highlightthickness=1)
            w = tk.Text(wrap, height=3, wrap="word", font="Body", bd=0, highlightthickness=0,
                        bg=SURFACE, fg=TEXT, padx=px(8), pady=px(6), insertbackground=TEXT)
            w.insert("1.0", value)
            w.pack(fill="both", expand=True)
            return w, wrap
        if f["type"] == "select":
            opts = list(f.get("options") or [])
            if value and value not in opts:
                opts = [value] + opts      # 保留不在当前选项内的历史值，避免一保存就丢
            w = ttk.Combobox(parent, values=opts, state="readonly", font="Body")
            w.set(value)
            w.bind("<Return>", lambda e: self.save())
            return w, None
        w = ttk.Entry(parent, font="Body")
        w.insert(0, value)
        w.bind("<Return>", lambda e: self.save())
        return w, None

    def _value(self, widget):
        if isinstance(widget, tk.Text):
            return widget.get("1.0", "end-1c").strip()
        return widget.get().strip()

    def collect(self):
        return {fid: self._value(w) for fid, w in self.widgets.items()}

    def _snapshot(self):
        return tuple(sorted(self.collect().items()))

    def _set_error(self, fid, text):
        cell = self.cells.get(fid)
        label = self.error_labels.get(fid)
        widget = self.widgets.get(fid)
        if text:
            if isinstance(cell, tk.Frame):
                cell.configure(highlightbackground=DANGER)
            elif widget is not None:
                try:
                    widget.state(["invalid"])
                except Exception:
                    pass
            if label is not None:
                label.configure(text=text)
        else:
            if isinstance(cell, tk.Frame):
                cell.configure(highlightbackground=BORDER_STRONG)
            elif widget is not None:
                try:
                    widget.state(["!invalid"])
                except Exception:
                    pass
            if label is not None:
                label.configure(text="")

    def _clear_errors(self):
        for fid in self.widgets:
            self._set_error(fid, "")

    def _validate(self):
        values = self.collect()
        errors = {}
        for f in self.fields:
            v = str(values.get(f["id"], "") or "").strip()
            if f.get("required") and not v:
                errors[f["id"]] = "必填项，请填写"
            elif v and f["type"] == "number":
                try:
                    float(v.replace(",", "").replace("，", ""))
                except ValueError:
                    errors[f["id"]] = "只能填数字，例如 3000 或 3000.50"
            elif v and f["type"] == "date" and normalize_date(v) is None:
                errors[f["id"]] = "日期格式不正确，请按 2024-01-31 填写"
            elif v and f["type"] == "select" and f.get("options") and v not in f["options"]:
                old = str(((self.record or {}).get("values") or {}).get(f["id"], "") or "").strip()
                if v != old:
                    errors[f["id"]] = "只能填：" + "、".join(f["options"])
            elif v and f["name"] in ID_CANDIDATES:
                vid = norm_id(v)
                if re.fullmatch(r"[0-9Xx]+", vid) and len(vid) not in (15, 18):
                    errors[f["id"]] = "身份证号应为 15 位或 18 位"
        return values, errors

    def save(self, again=False):
        values, errors = self._validate()
        self._clear_errors()
        if errors:
            for fid, text in errors.items():
                self._set_error(fid, text)
            self.banner_box.show("error", "有 %d 处需要修改，请检查标红字段。" % len(errors))
            first = next(iter(errors))
            widget = self.widgets.get(first)
            if widget is not None:
                widget.focus_set()
            return
        try:
            if self.record:
                self.store.update(self.record["id"], values)
                msg = "已保存修改"
            else:
                self.store.create(values)
                msg = "已新增一条记录"
        except DuplicateError as e:
            self._ask_duplicate(values, e.matches)
            return
        except ValueError as e:
            self.banner_box.show("error", str(e))
            return
        except OSError as e:
            log_error("保存记录", str(e))
            self.banner_box.show("error", "没有保存成功，原数据未改变：写入数据文件失败（%s）。"
                                          "请检查磁盘空间或数据目录权限后重试。" % e)
            self.app.refresh()
            return
        if again and not self.record:
            self._reset_after_save()
            self.banner_box.show("success", "已新增一条记录，可继续录入下一条。")
            self.app.flash("已保存 1 条记录")
            self.app.refresh()
            return
        self._closed = True
        self.grab_release()
        self.destroy()
        self.app.flash(msg)
        self.app.refresh()

    def _reset_after_save(self):
        keep_types = ("select",)
        keep_names = ("院系", "学院", "年级", "年度", "系别", "专业", "减免类型", "补偿/代偿类型")
        for f in self.fields:
            if f["type"] in keep_types or f["name"] in keep_names:
                continue
            w = self.widgets.get(f["id"])
            if isinstance(w, tk.Text):
                w.delete("1.0", "end")
            elif w is not None:
                try:
                    if isinstance(w, ttk.Combobox):
                        continue
                    w.delete(0, "end")
                except Exception:
                    pass
        self._initial = self._snapshot()

    def _ask_duplicate(self, values, matches):
        def on_confirm(reason):
            try:
                if self.record:
                    self.store.update(self.record["id"], values, allow_duplicate=True, dup_reason=reason)
                else:
                    self.store.create(values, allow_duplicate=True, dup_reason=reason)
            except ValueError as e:
                self.banner_box.show("error", str(e))
                return
            except OSError as e:
                log_error("保存重复记录", str(e))
                self.banner_box.show("error", "没有保存成功，原数据未改变：写入数据文件失败（%s）。"
                                              "请检查磁盘空间或数据目录权限。" % e)
                return
            self._closed = True
            self.grab_release()
            self.destroy()
            self.app.flash("已作为重复记录保存")
            self.app.refresh()

        DuplicateDialog(self, self.store, matches, self.fields, on_confirm)

    def _try_close(self):
        if self._closed:
            return
        if self._initial is not None and self._snapshot() != self._initial:
            ok = ConfirmDialog.ask(self, "放弃未保存的修改？",
                                   "当前填写的内容还没有保存，关闭后这些内容会丢失。",
                                   ok_text="放弃修改", danger=True)
            if not ok:
                return
        self._closed = True
        try:
            self.grab_release()
        except Exception:
            pass
        self.destroy()

# --------------------------------------------------------------------------
# 字段管理窗口
# --------------------------------------------------------------------------
class FieldsDialog(tk.Toplevel):
    def __init__(self, app):
        super().__init__(app.root)
        self.app = app
        self.store = app.store
        self.module_key = app.store.active
        self.draft = [
            {"id": f.get("id"), "name": f["name"], "type": f["type"],
             "required": bool(f.get("required")), "options": list(f.get("options") or [])}
            for f in app.store.mod_fields(self.module_key)
        ]
        self.rows = []
        self.title("字段管理")
        self.configure(bg=SURFACE)
        self.transient(app.root)
        self.resizable(False, True)
        self.protocol("WM_DELETE_WINDOW", self.destroy)

        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(8)))
        head.pack(fill="x")
        ttk.Label(head, text="字段管理 · %s" % self.store.label(self.module_key),
                  style="Title.TLabel").pack(anchor="w")
        box = BannerBox(head, wraplength=px(660))
        box.pack(fill="x", pady=(px(8), 0))
        box.show("info", "各表的字段相互独立。可修改名称、类型、是否必填，用「上移/下移」调整列顺序。"
                         "删除字段会同时删除该列数据；「姓名」「身份证号」影响查重，请谨慎改名。")

        body = ScrollFrame(self, height=px(430), width=px(720))
        body.pack(fill="both", expand=True, padx=px(20), pady=(px(8), 0))
        self.list_frame = ttk.Frame(body.inner, style="Card.TFrame")
        self.list_frame.pack(fill="both", expand=True)
        self.list_frame.columnconfigure(0, weight=1)

        self.banner_box = BannerBox(self, wraplength=px(660))
        self.banner_box.pack(fill="x", padx=px(20), pady=(px(6), 0))

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        ttk.Button(foot, text="＋ 添加字段", style="Ghost.TButton", command=self.add_field).pack(side="left")
        ttk.Button(foot, text="保存字段", style="Primary.TButton",
                   command=self.save).pack(side="right")
        ttk.Button(foot, text="取消", style="Secondary.TButton",
                   command=self.destroy).pack(side="right", padx=(0, px(8)))

        self._render()
        self.bind("<Escape>", lambda e: self.destroy())
        self.geometry("%dx%d" % (px(760), px(700)))
        center_window(self, app.root)
        self.grab_set()

    def _sync(self):
        for i, row in enumerate(self.rows):
            if i >= len(self.draft):
                break
            item = self.draft[i]
            item["name"] = row["name"].get().strip()
            item["type"] = LABEL_TYPE.get(row["type"].get(), "text")
            item["required"] = bool(row["required"].get())
            opt_w = row.get("options")
            item["options"] = [] if opt_w is None else [
                o.strip() for o in opt_w.get().replace("，", ",").split(",") if o.strip()]

    def _render(self):
        for child in self.list_frame.winfo_children():
            child.destroy()
        self.rows = []

        header = tk.Frame(self.list_frame, bg=SUBTLE)
        header.grid(row=0, column=0, sticky="ew")
        header.columnconfigure(0, weight=1)
        header.columnconfigure(1, minsize=px(150))
        header.columnconfigure(2, minsize=px(56))
        header.columnconfigure(3, minsize=px(120))
        for col, text in ((0, "字段名称"), (1, "类型"), (2, "必填"), (3, "操作")):
            tk.Label(header, text=text, bg=SUBTLE, fg=TEXT_2, font="SmallBold").grid(
                row=0, column=col, sticky="w", padx=px(8), pady=px(7))

        for i, item in enumerate(self.draft):
            rowf = tk.Frame(self.list_frame, bg=SURFACE)
            rowf.grid(row=i + 1, column=0, sticky="ew", pady=(0, 1))
            rowf.columnconfigure(0, weight=1)
            rowf.columnconfigure(1, minsize=px(150))
            rowf.columnconfigure(2, minsize=px(56))
            rowf.columnconfigure(3, minsize=px(120))

            name = ttk.Entry(rowf, font="Body")
            name.insert(0, item["name"])
            name.grid(row=0, column=0, sticky="ew", padx=(px(6), px(6)), pady=px(3))

            type_box = ttk.Combobox(rowf, values=[lbl for _, lbl in FIELD_TYPES], state="readonly",
                                    font="Body", width=12)
            type_box.set(TYPE_LABEL.get(item["type"], "单行文本"))
            type_box.grid(row=0, column=1, sticky="ew", padx=px(4), pady=px(5))

            req = tk.BooleanVar(value=item["required"])
            CheckBox(rowf, req).grid(row=0, column=2, sticky="w", padx=(px(18), px(4)))

            tools = tk.Frame(rowf, bg=SURFACE)
            tools.grid(row=0, column=3, sticky="e", padx=(0, px(6)))
            up = ttk.Button(tools, text="上移", width=4, style="Mini.TButton",
                            command=lambda i=i: self.move(i, -1))
            down = ttk.Button(tools, text="下移", width=4, style="Mini.TButton",
                              command=lambda i=i: self.move(i, 1))
            dele = ttk.Button(tools, text="×", width=2, style="MiniDanger.TButton",
                              command=lambda i=i: self.remove(i))
            up.pack(side="left")
            down.pack(side="left", padx=px(4))
            dele.pack(side="left")
            if i == 0:
                up.state(["disabled"])
            if i == len(self.draft) - 1:
                down.state(["disabled"])

            opt_wrap = tk.Frame(rowf, bg=SURFACE)
            opt_wrap.columnconfigure(1, weight=1)
            tk.Label(opt_wrap, text="下拉选项（逗号分隔）：", bg=SURFACE, fg=TEXT_3,
                     font="Micro").grid(row=0, column=0, sticky="w")
            options = ttk.Entry(opt_wrap, font="Body")
            options.insert(0, ",".join(item.get("options") or []))
            options.grid(row=0, column=1, sticky="ew", padx=(px(4), px(6)))
            if item["type"] == "select":
                opt_wrap.grid(row=1, column=0, columnspan=4, sticky="ew", padx=(px(6), px(6)),
                              pady=(0, px(6)))
            type_box.bind("<<ComboboxSelected>>",
                          lambda e, i=i, w=opt_wrap, box=type_box: self._on_type(i, box, w))

            self.rows.append({"name": name, "type": type_box, "required": req, "options": options,
                              "opt_wrap": opt_wrap})
            tk.Frame(self.list_frame, bg=BORDER, height=1).grid(row=i + 1, column=0, sticky="sew")

        if not self.draft:
            tk.Label(self.list_frame, text="还没有字段，点击「＋ 添加字段」开始。", bg=SURFACE,
                     fg=TEXT_3, font="Small").grid(row=1, column=0, pady=px(20))

    def _on_type(self, i, box, opt_wrap):
        ftype = LABEL_TYPE.get(box.get(), "text")
        self.draft[i]["type"] = ftype
        if ftype == "select":
            opt_wrap.grid(row=1, column=0, columnspan=4, sticky="ew", padx=(px(6), px(6)), pady=(0, px(6)))
        else:
            opt_wrap.grid_remove()

    def add_field(self):
        self._sync()
        self.draft.append({"id": None, "name": "", "type": "text", "required": False, "options": []})
        self._render()
        self.rows[-1]["name"].focus_set()

    def move(self, i, delta):
        self._sync()
        j = i + delta
        if 0 <= j < len(self.draft):
            self.draft[i], self.draft[j] = self.draft[j], self.draft[i]
            self._render()

    def remove(self, i):
        self._sync()
        if len(self.draft) <= 1:
            self.banner_box.show("error", "至少要保留一个字段。")
            return
        item = self.draft[i]
        fid = item.get("id")
        has_data = fid and any(r["values"].get(fid) for r in self.store.mod(self.module_key)["records"])
        if has_data:
            ok = ConfirmDialog.ask(
                self, "删除字段？",
                "删除「%s」会同时删除本表所有记录中这一列的数据，且无法恢复。"
                % (item["name"] or "该字段"), ok_text="删除", danger=True)
            if not ok:
                return
        self.draft.pop(i)
        self._render()

    def save(self):
        self._sync()
        names = [d["name"] for d in self.draft]
        if any(not n for n in names):
            self.banner_box.show("error", "字段名称不能为空，请补全所有字段名。")
            return
        if len(set(names)) != len(names):
            self.banner_box.show("error", "字段名称不能重复，请修改重复的字段名。")
            return
        for d in self.draft:
            if d["type"] == "select" and not d["options"]:
                self.banner_box.show("error", "「%s」是下拉选择，请至少填写一个选项。" % (d["name"] or "字段"))
                return
        try:
            self.store.set_fields(self.draft, self.module_key)
        except ValueError as e:
            self.banner_box.show("error", "保存失败：%s" % e)
            return
        except OSError as e:
            log_error("保存字段", str(e))
            self.banner_box.show("error", "没有保存成功，原数据未改变：写入数据文件失败（%s）。"
                                          "请检查磁盘空间或数据目录权限。" % e)
            return
        self.destroy()
        self.app.flash("字段设置已保存")
        self.app.refresh()


# --------------------------------------------------------------------------
# 导入向导（三步：选择文件 / 处理重复 / 写入）
# --------------------------------------------------------------------------
class StrategyCard(tk.Frame):
    """卡片式单选：整卡可点，选中为主色边 + 浅蓝底。"""

    def __init__(self, master, value, title, desc, count_text, variable, on_change):
        super().__init__(master, bg=SURFACE, highlightthickness=1, highlightbackground=BORDER)
        self.value = value
        self.variable = variable
        self.on_change = on_change
        self.dot = tk.Canvas(self, width=px(16), height=px(16), bg=SURFACE, highlightthickness=0)
        self.dot.pack(side="left", padx=(px(12), px(8)))
        text = tk.Frame(self, bg=SURFACE)
        text.pack(side="left", fill="both", expand=True, pady=px(7))
        self.title = tk.Label(text, text=title, bg=SURFACE, fg=TEXT, font="BodyBold", anchor="w")
        self.title.pack(fill="x")
        self.desc = tk.Label(text, text=desc, bg=SURFACE, fg=TEXT_3, font="Small",
                             anchor="w", justify="left")
        self.desc.pack(fill="x", pady=(px(2), 0))
        self.count = tk.Label(self, text=count_text, bg=SURFACE, fg=TEXT_2, font="Small")
        self.count.pack(side="right", padx=px(12))
        for w in (self, text, self.title, self.desc, self.dot, self.count):
            w.bind("<Button-1>", self._select)
        self.refresh()

    def _select(self, _e=None):
        self.variable.set(self.value)
        self.on_change()

    def refresh(self):
        active = self.variable.get() == self.value
        bg = PRIMARY_TINT if active else SURFACE
        self.configure(bg=bg, highlightthickness=2 if active else 1,
                       highlightbackground=PRIMARY if active else BORDER)
        for w in (self.dot, self.title.master, self.title, self.desc, self.count):
            w.configure(bg=bg)
        self.dot.delete("all")
        self.dot.create_oval(3, 3, px(13), px(13), outline=PRIMARY if active else BORDER_STRONG,
                             width=1)
        if active:
            self.dot.create_oval(6, 6, px(10), px(10), fill=PRIMARY, outline=PRIMARY)


class ImportDialog(tk.Toplevel):
    def __init__(self, app, path, key):
        super().__init__(app.root)
        self.app = app
        self.store = app.store
        self.path = path
        self.key = key
        self.queue = queue.Queue()
        self.cancel_ev = threading.Event()
        self.plan = []
        self.headers = []
        self.rows = []
        self.mapping = {}
        self.decisions = {}
        self.phase = "read"
        self.step = 1
        self._closed = False
        self._after = None
        self._cards = []
        self.title("批量导入 · %s" % self.store.label(key))
        self.configure(bg=SURFACE)
        self.transient(app.root)
        self.resizable(False, False)
        self.protocol("WM_DELETE_WINDOW", self._cancel)
        app._import_dialog = self
        app.set_busy(True)

        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(14), px(20), px(6)))
        head.pack(fill="x")
        ttk.Label(head, text="批量导入", style="Title.TLabel").pack(anchor="w")
        ttk.Label(head, text="%s　·　%s" % (self.store.label(key), os.path.basename(path)),
                  style="Hint.TLabel").pack(anchor="w", pady=(px(4), 0))

        self.stepbar = StepBar(self, ("选择文件", "处理重复记录", "查看结果"))
        self.stepbar.pack(fill="x")
        self.stepbar.set_step(1)

        self.body = ttk.Frame(self, style="Card.TFrame")
        self.body.pack(fill="both", expand=True)

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        self.back_btn = ttk.Button(foot, text="← 上一步", style="Ghost.TButton", command=self._back)
        self.back_btn.pack(side="left")
        self.next_btn = ttk.Button(foot, text="下一步：处理重复记录", style="Primary.TButton",
                                   command=self._next, state="disabled")
        self.next_btn.pack(side="right")
        self.cancel_btn = ttk.Button(foot, text="取消", style="Secondary.TButton", command=self._cancel)
        self.cancel_btn.pack(side="right", padx=(0, px(8)))

        self.geometry("%dx%d" % (px(860), px(680)))
        center_window(self, app.root)
        self.grab_set()
        self.bind("<Escape>", lambda e: self._cancel())
        self._show_step1()
        self._after = self.after(80, self._poll)
        threading.Thread(target=self._read_worker, daemon=True).start()

    # ---------- 线程 ----------
    def _read_worker(self):
        try:
            fields = self.store.mod_fields(self.key)
            headers, rows = read_import_file(self.path, fields)
            mapping, unmatched, ambiguous = match_headers(headers, fields)
            data_cols = [c for c in unmatched
                         if any(str(raw.get(c, "")).strip() for _, raw in rows[:300])]
            self.queue.put(("read_done", headers, rows, mapping, unmatched, data_cols, ambiguous))
        except Exception as e:
            log_error("导入-读取", "".join(traceback.format_exception(*sys.exc_info())))
            self.queue.put(("read_error", str(e) or "文件格式不正确"))

    def _classify_worker(self):
        try:
            plan = self.store.build_import_plan(
                self.headers, self.rows, self.key, mapping=self.mapping,
                progress=lambda d, t: self.queue.put(("scan_progress", d, t)),
                cancel=self.cancel_ev)
            self.queue.put(("scan_done", plan))
        except Exception as e:
            log_error("导入-检查", "".join(traceback.format_exception(*sys.exc_info())))
            self.queue.put(("scan_error", str(e)))

    def _apply_worker(self, mode, reason, decisions):
        try:
            summary, results = self.store.apply_import_plan(
                self.plan, mapping=self.mapping, key=self.key, mode=mode, reason=reason,
                decisions=decisions,
                progress=lambda d, t: self.queue.put(("apply_progress", d, t)),
                cancel=self.cancel_ev)
            self.queue.put(("apply_done", summary, results))
        except OSError as e:
            log_error("导入-写入", "".join(traceback.format_exception(*sys.exc_info())))
            try:
                self.store.reload(self.store.path)
            except Exception:
                pass
            self.queue.put(("apply_error", "写入数据文件失败，已回滚到导入前的数据：%s" % e))
        except Exception as e:
            log_error("导入-写入", "".join(traceback.format_exception(*sys.exc_info())))
            self.queue.put(("apply_error", "写入数据时出错，已回滚，详见 error.log：%s" % e))

    # ---------- 轮询 ----------
    def _poll(self):
        if self._closed:
            return
        msgs = []
        try:
            while True:
                msgs.append(self.queue.get_nowait())
        except queue.Empty:
            pass
        last_progress = None
        for msg in msgs:
            if msg[0] in ("scan_progress", "apply_progress"):
                last_progress = msg
                continue
            if last_progress is not None:
                self._handle(last_progress)
                last_progress = None
            self._handle(msg)
            if self._closed:
                return
        if last_progress is not None:
            self._handle(last_progress)
        if not self._closed:
            self._after = self.after(80, self._poll)

    def _handle(self, msg):
        if self._closed:
            return
        kind = msg[0]
        if kind == "read_done":
            if self.cancel_ev.is_set():
                self._close_and_flash("已取消导入，未写入记录")
                return
            self.headers, self.rows = msg[1], msg[2]
            self.mapping, self.unmatched, self.data_cols, self.ambiguous = msg[3], msg[4], msg[5], msg[6]
            self.phase = "ready"
            self._show_step1(done=True)
        elif kind == "read_error":
            self.phase = "error"
            self._status_label.configure(
                text="无法读取文件：%s。请确认是 .xlsx 或 .csv，且文件未被占用。" % msg[1],
                fg=DANGER)
            self.cancel_btn.configure(text="关闭")
            self.next_btn.state(["disabled"])
        elif kind == "scan_progress":
            self._status_label.configure(
                text="正在检查第 %d / %d 行…" % (msg[1], msg[2]), fg=TEXT_2)
            self.progress.configure(maximum=max(msg[2], 1), value=msg[1])
        elif kind == "scan_done":
            if self.cancel_ev.is_set():
                self._close_and_flash("已取消导入，未写入记录")
                return
            self.plan = msg[1]
            self.phase = "strategy"
            self._show_step2()
        elif kind == "scan_error":
            self.phase = "error"
            self._status_label.configure(text="无法导入：%s" % msg[1], fg=DANGER)
            self.next_btn.state(["disabled"])
            self.cancel_btn.configure(text="关闭")
        elif kind == "apply_progress":
            done, total = msg[1], msg[2]
            self.progress.configure(maximum=max(total, 1), value=done)
            self._status_label.configure(text="正在写入第 %d / %d 行…" % (done, total), fg=TEXT_2)
            self._detail_label.configure(text="已处理 %d 行，剩余 %d 行。" % (done, max(total - done, 0)))
        elif kind == "apply_done":
            self._finish(msg[1], msg[2])
        elif kind == "apply_error":
            self.phase = "error"
            self._status_label.configure(text=msg[1], fg=DANGER)
            self.cancel_btn.configure(text="关闭")
            self.next_btn.state(["disabled"])
            self.app.refresh()

    # ---------- 第 1 步 ----------
    def _show_step1(self, done=False):
        self.stepbar.set_step(1)
        # 从第 2/3 步返回时主按钮文案要复位，避免还挂着「开始导入 N 条」
        self.next_btn.configure(text="下一步：处理重复记录", style="Primary.TButton")
        self.next_btn.pack(side="right")
        self.cancel_btn.configure(text="取消导入", style="Secondary.TButton")
        self.cancel_btn.state(["!disabled"])
        self.cancel_btn.pack(side="right", padx=(0, px(8)))
        for child in self.body.winfo_children():
            child.destroy()
        wrap = ttk.Frame(self.body, style="Card.TFrame", padding=(px(20), px(8), px(20), px(8)))
        wrap.pack(fill="both", expand=True)

        path_box = tk.Frame(wrap, bg=SUBTLE, highlightbackground=BORDER, highlightthickness=1)
        path_box.pack(fill="x")
        tk.Label(path_box, text=self.path, bg=SUBTLE, fg=TEXT_2, font="Mono", anchor="w",
                 padx=px(10), pady=px(8)).pack(side="left", fill="x", expand=True)
        ttk.Button(path_box, text="重新选择文件…", style="Ghost.TButton",
                   command=self._reselect).pack(side="right", padx=px(6), pady=px(4))

        self.meta_label = tk.Label(wrap, text="正在读取文件…", bg=SURFACE, fg=TEXT_3,
                                   font="Small", anchor="w")
        self.meta_label.pack(fill="x", pady=(px(8), 0))
        if done:
            self.meta_label.configure(
                text="%d 行数据 · %d 列　（表头在前 8 行内自动识别，空行与合计行已跳过）"
                     % (len(self.rows), len(self.headers)))
        self.back_btn.state(["disabled"])
        self.progress = ttk.Progressbar(wrap, mode="determinate", maximum=100, value=0,
                                        style="Primary.Horizontal.TProgressbar")
        if not done:
            self.progress.pack(fill="x", pady=(px(8), 0))
        self._status_label = tk.Label(
            wrap, text="读取完成，核对预览后可点「下一步」。" if done else "正在读取文件，请稍候…",
            bg=SURFACE, fg=TEXT_2, font="Small", anchor="w")
        self._status_label.pack(fill="x", pady=(px(6), 0))

        banner(wrap, "info", "支持 .xlsx / .csv；表头在前 8 行内自动识别，列名可带「（元）」"
                             "「（本科/专科）」等说明；缺必填列会拒绝导入。本页预览不会写入系统。",
               wraplength=px(780)).pack(fill="x", pady=(px(10), 0))
        if done:
            fields = self.store.mod_fields(self.key)
            missing = [f["name"] for f in fields if f.get("required") and f["id"] not in self.mapping]
            if missing:
                banner(wrap, "error", "导入文件缺少必填列：%s。请补上该列后重新选择文件。" % "、".join(missing),
                       wraplength=px(780)).pack(fill="x", pady=(px(8), 0))
                self.next_btn.state(["disabled"])
            elif self.data_cols:
                banner(wrap, "warn",
                       "有 %d 列未识别，本次不会导入：%s。如需导入，请在「字段管理」添加同名字段，"
                       "或把列名改成与字段一致。" % (len(self.data_cols), "、".join(self.data_cols[:8])),
                       wraplength=px(780)).pack(fill="x", pady=(px(8), 0))
            if not self._has_dupe_fields():
                banner(wrap, "warn", "本表没有「姓名」或「身份证号」字段，无法查重，本次导入不做重复判断。",
                       wraplength=px(780)).pack(fill="x", pady=(px(8), 0))

        tk.Label(wrap, text="预览前 5 行（不会写入系统）", bg=SURFACE, fg=TEXT_3,
                 font="Micro", anchor="w").pack(fill="x", pady=(px(12), px(4)))
        table = tk.Frame(wrap, bg=SURFACE)
        table.pack(fill="x")
        cols = ["c%d" % i for i in range(len(self.headers))]
        tree = ttk.Treeview(table, columns=cols, show="headings", height=5, selectmode="none")
        for i, h in enumerate(self.headers):
            tree.heading(cols[i], text=h, anchor="w")
            tree.column(cols[i], width=px(120), anchor="w", stretch=True)
        for _, raw in self.rows[:5]:
            tree.insert("", "end", values=[raw.get(h, "") for h in self.headers])
        sb = ttk.Scrollbar(table, orient="horizontal", command=tree.xview)
        tree.configure(xscrollcommand=sb.set)
        tree.pack(fill="both", expand=True)
        sb.pack(fill="x")

        if done and self.phase == "ready":
            self.next_btn.state(["!disabled"])

    def _head_hint(self):
        return 8

    def _has_dupe_fields(self):
        fields = self.store.mod_fields(self.key)
        return bool(pick_field(fields, NAME_CANDIDATES) and pick_field(fields, ID_CANDIDATES)) or \
            bool(pick_field(fields, NAME_CANDIDATES))

    def _reselect(self):
        path = filedialog.askopenfilename(
            parent=self, title="选择要导入的文件（%s）" % self.store.label(self.key),
            filetypes=[("Excel / CSV", "*.xlsx *.csv"), ("Excel 工作簿", "*.xlsx"),
                       ("CSV 文件", "*.csv"), ("所有文件", "*.*")])
        if not path:
            return
        if self.phase not in ("read", "ready", "error"):
            return
        self.path = path
        self.phase = "read"
        self.cancel_ev.clear()
        self.next_btn.state(["disabled"])
        self._show_step1()
        threading.Thread(target=self._read_worker, daemon=True).start()

    # ---------- 第 2 步 ----------
    def _show_step2(self):
        self.stepbar.set_step(2)
        self.step = 2
        for child in self.body.winfo_children():
            child.destroy()
        dup = sum(1 for p in self.plan if p["status"] == "dup")
        dupfile = sum(1 for p in self.plan if p["status"] == "dupfile")
        fail = sum(1 for p in self.plan if p["status"] == "fail")
        ok = sum(1 for p in self.plan if p["status"] == "ok")
        wrap = ttk.Frame(self.body, style="Card.TFrame", padding=(px(20), px(4), px(20), px(4)))
        wrap.pack(fill="both", expand=True)

        tk.Label(wrap, text="%s　·　%d 行数据 · %d 列" % (os.path.basename(self.path), len(self.rows),
                                                     len(self.headers)),
                 bg=SURFACE, fg=TEXT_3, font="Small", anchor="w").pack(fill="x")
        if dup + dupfile:
            banner(wrap, "warn",
                   "%d 行中有 %d 行与系统现有记录重复（按「姓名 + 身份证号」判定），"
                   "另有 %d 行在文件内重复。请选择这 %d 行的处理方式，仅对本次导入生效。"
                   % (len(self.plan), dup, dupfile, dup + dupfile),
                   wraplength=px(780)).pack(fill="x", pady=(px(8), 0))
        else:
            banner(wrap, "success", "没有发现重复记录，%d 行都可以导入。" % len(self.plan),
                   wraplength=px(780)).pack(fill="x", pady=(px(8), 0))

        section_line(wrap, "重复记录处理方式").pack(fill="x", pady=(px(8), px(4)))
        self._mode_var = tk.StringVar(value=self._mode_var.get() if hasattr(self, "_mode_var") else "skip")
        self._cards = []
        specs = (("skip", "跳过重复记录（推荐）",
                  "保留系统里已有的记录，不做修改，只把新记录导入进来。", "跳过 %d 行" % (dup + dupfile)),
                 ("update", "覆盖更新已有记录",
                  "用本行非空内容更新系统中姓名与身份证号相同的记录；空单元格保留原值。", "更新 %d 行" % (dup + dupfile)),
                 ("add", "填写原因后新增",
                  "这 %d 行各新增一条记录，原因写入备注，便于日后核查。" % (dup + dupfile),
                  "新增 %d 行" % (dup + dupfile)))
        for val, title, desc, count_text in specs:
            card = StrategyCard(wrap, val, title, desc, count_text, self._mode_var, self._on_mode)
            card.pack(fill="x", pady=(0, px(4)))
            self._cards.append(card)

        tk.Label(wrap, text="统一原因（选「填写原因后新增」时必填，将写入备注）", bg=SURFACE,
                 fg=TEXT_2, font="Small", anchor="w").pack(fill="x", pady=(px(6), px(3)))
        self.reason_var = getattr(self, "reason_var", tk.StringVar())
        self.reason_entry = ttk.Entry(wrap, textvariable=self.reason_var, font="Body")
        self.reason_entry.pack(fill="x")
        self.per_row = getattr(self, "per_row", tk.BooleanVar(value=False))
        CheckBox(wrap, self.per_row, "重复项逐行确认处理方式（适合重复情况复杂时）").pack(
            anchor="w", pady=(px(6), 0))

        summary = tk.Frame(wrap, bg=SUBTLE, highlightbackground=BORDER, highlightthickness=1)
        summary.pack(fill="x", pady=(px(8), px(2)))
        self.summary_label = tk.Label(summary, text="", bg=SUBTLE, fg=TEXT_2, font="Small",
                                      anchor="w", padx=px(10), pady=px(7))
        self.summary_label.pack(fill="x")

        self._status_label = tk.Label(wrap, text="", bg=SURFACE, fg=TEXT_3, font="Micro", anchor="w")
        self._status_label.pack(fill="x")
        self.back_btn.state(["!disabled"])
        self.cancel_btn.configure(text="取消导入")
        self.next_btn.state(["!disabled"])
        self._on_mode()

    def _update_summary(self, ok, updated, skipped, fail, total_after):
        self.summary_label.configure(
            text="导入后预期：新增 %d 条 · 更新 %d 条 · 跳过 %d 条 · 未导入 %d 条 · 本表共 %d 条"
                 % (ok, updated, skipped, fail, total_after))

    def _on_mode(self):
        if not hasattr(self, "reason_entry"):
            return
        mode = self._mode_var.get()
        self.reason_entry.configure(state="normal" if mode == "add" else "disabled")
        for card in self._cards:
            card.refresh()
        dup = sum(1 for p in self.plan if p["status"] in ("dup", "dupfile"))
        ok = sum(1 for p in self.plan if p["status"] == "ok")
        fail = sum(1 for p in self.plan if p["status"] == "fail")
        if mode == "add":
            new_n, upd_n, skip_n = ok + dup, 0, 0
            label = "开始导入 %d 条（含重复原因新增 %d 条）" % (new_n, dup)
        elif mode == "update":
            new_n, upd_n, skip_n = ok, dup, 0
            label = "覆盖更新 %d 条" % dup
        else:
            new_n, upd_n, skip_n = ok, 0, dup
            label = "开始导入 %d 条" % ok
        self._update_summary(new_n, upd_n, skip_n, fail, self.store.count(self.key) + new_n)
        self.next_btn.configure(text=label)

    # ---------- 第 3 步 ----------
    def _show_step3(self):
        self.stepbar.set_step(3)
        self.step = 3
        for child in self.body.winfo_children():
            child.destroy()
        wrap = ttk.Frame(self.body, style="Card.TFrame", padding=(px(20), px(14), px(20), px(10)))
        wrap.pack(fill="both", expand=True)
        tk.Label(wrap, text="正在写入系统", bg=SURFACE, fg=TEXT, font="Title", anchor="w").pack(fill="x")
        tk.Label(wrap, text="%s　·　%d 行　·　处理方式「%s」"
                            % (os.path.basename(self.path), len(self.plan),
                               {"skip": "跳过重复记录", "update": "覆盖更新", "add": "填原因新增"}.get(
                                   self._mode_var.get(), "跳过重复记录")),
                 bg=SURFACE, fg=TEXT_3, font="Small", anchor="w").pack(fill="x", pady=(px(4), px(10)))
        self.progress = ttk.Progressbar(wrap, mode="determinate", maximum=max(len(self.plan), 1),
                                        value=0, style="Primary.Horizontal.TProgressbar")
        self.progress.pack(fill="x")
        self._status_label = tk.Label(wrap, text="正在写入…", bg=SURFACE, fg=TEXT_2, font="Small",
                                      anchor="w")
        self._status_label.pack(fill="x", pady=(px(8), 0))
        self._detail_label = tk.Label(wrap, text="", bg=SURFACE, fg=TEXT_3, font="Micro", anchor="w")
        self._detail_label.pack(fill="x")
        banner(wrap, "info", "中途停止时，已写入的记录会保留，不会回滚。修正后重新导入，"
                             "已写入的行会被识别为重复并自动跳过，不会重复添加。",
               wraplength=px(780)).pack(fill="x", pady=(px(12), 0))
        tk.Label(wrap, text="窗口关闭等同于点「停止」：先完成当前行，再保留已写入的数据。",
                 bg=SURFACE, fg=TEXT_3, font="Micro", anchor="w").pack(fill="x", pady=(px(8), 0))

        self.back_btn.state(["disabled"])
        self.cancel_btn.pack_forget()
        self.next_btn.configure(text="停止导入", style="DangerSolid.TButton")
        self.next_btn.state(["!disabled"])
        self.next_btn.pack(side="right")

    # ---------- 页脚动作 ----------
    def _next(self):
        if self.phase == "apply":
            self._cancel()
            return
        if self.phase == "ready":
            self.phase = "scan"
            self.next_btn.state(["disabled"])
            self.cancel_ev.clear()
            self._status_label.configure(text="正在检查重复…", fg=TEXT_2)
            threading.Thread(target=self._classify_worker, daemon=True).start()
        elif self.phase == "strategy":
            mode = self._mode_var.get()
            reason = self.reason_var.get().strip() if mode == "add" else ""
            dups = [p for p in self.plan if p["status"] in ("dup", "dupfile")]
            self.decisions = {}
            if mode == "add" and not reason and not self.per_row.get():
                self._status_label.configure(
                    text="选择「填写原因后新增」时，请填写统一原因，或勾选「逐行确认」。", fg=DANGER)
                return
            if dups and self.per_row.get():
                dlg = DupRowDialog(self, dups, mode)
                self.wait_window(dlg)
                if not dlg.confirmed:
                    # 取消：退回第二步，不写入、不改 data.json
                    self._status_label.configure(text="已取消逐行确认，请重新选择处理方式。", fg=TEXT_2)
                    return
                self.decisions = {row: tuple(v) for row, v in dlg.decisions.items()}
            self.phase = "apply"
            self._show_step3()
            self._apply_thread = threading.Thread(
                target=self._apply_worker, args=(mode, reason, self.decisions), daemon=True)
            self._apply_thread.start()

    def _back(self):
        if self.phase == "strategy":
            self.phase = "ready"
            self._show_step1(done=True)

    def _finish(self, summary, results):
        cancelled = bool(summary.get("cancel"))
        self._close()
        self.app.refresh()
        ImportResultDialog(self.app, summary, results, self.key, self.path,
                           self._mode_var.get(), cancelled)

    def _close_and_flash(self, text):
        self._close()
        self.app.flash(text)

    def _close(self):
        if self._closed:
            return
        self._closed = True
        if self._after:
            try:
                self.after_cancel(self._after)
            except Exception:
                pass
        try:
            self.grab_release()
        except Exception:
            pass
        self.destroy()
        self.app._import_dialog = None
        self.app.set_busy(False)

    def _cancel(self):
        if self.phase in ("read", "scan"):
            self.cancel_ev.set()
            self.cancel_btn.configure(text="正在停止…")
            self.cancel_btn.state(["disabled"])
            self._status_label.configure(text="正在停止，不会写入任何记录…", fg=TEXT_2)
            return
        if self.phase == "apply":
            if self.cancel_ev.is_set():
                return
            self.cancel_ev.set()
            self.next_btn.configure(text="正在停止…")
            self.next_btn.state(["disabled"])
            self._status_label.configure(text="正在停止，已写入的行会保留…", fg=WARNING)
            self._detail_label.configure(text="已请求停止：当前行写完即停，剩余行标记为「未处理」。")
            return
        self._close()


# --------------------------------------------------------------------------
# 导入结果窗口
# --------------------------------------------------------------------------
class ImportResultDialog(tk.Toplevel):
    def __init__(self, app, summary, results, module_key, path="", mode="skip", cancelled=False):
        super().__init__(app.root)
        self.app = app
        self.summary = summary
        self.results = list(results)
        self.module_key = module_key
        self.path = path
        self.cancelled = cancelled
        self._filter = "all"
        ok = summary.get("ok", 0) + summary.get("updated", 0) + summary.get("added", 0)
        self.ok_count = ok
        self.skip_count = summary.get("dup", 0) + summary.get("dupfile", 0)
        self.fail_count = summary.get("fail", 0)
        self.cancel_count = summary.get("cancel", 0)
        self.total = summary.get("total", len(self.results))
        self.title("导入结果 — %s" % self.app.store.label(module_key))
        self.configure(bg=SURFACE)
        self.transient(app.root)
        self.protocol("WM_DELETE_WINDOW", self._done)

        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(14), px(20), px(4)))
        head.pack(fill="x")
        ttk.Label(head, text="导入结果", style="Title.TLabel").pack(anchor="w")
        ttk.Label(head, text="%s　·　%s　·　处理方式「%s」"
                             % (self.app.store.label(module_key), os.path.basename(path or ""),
                                {"skip": "跳过重复记录", "update": "覆盖更新", "add": "填原因新增"}.get(mode, mode)),
                  style="Hint.TLabel").pack(anchor="w", pady=(px(4), 0))

        self._stepbar = StepBar(self, ("选择文件", "处理重复记录", "查看结果"))
        self._stepbar.pack(fill="x")
        self._stepbar.set_step(3)

        body = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(2), px(20), px(4)))
        body.pack(fill="both", expand=True)

        hero = tk.Frame(body, bg=SURFACE)
        hero.pack(fill="x", pady=(px(4), 0))
        if ok > 0 and not cancelled:
            mark_bg, mark_fg, mark, headline = SUCCESS_BG, SUCCESS, "✓", "导入完成"
        elif cancelled:
            mark_bg, mark_fg, mark, headline = WARNING_BG, WARNING, "●", "导入已停止"
        else:
            mark_bg, mark_fg, mark, headline = DANGER_BG, DANGER, "×", "没有导入任何记录"
        mark_box = tk.Frame(hero, bg=mark_bg, width=px(44), height=px(44),
                            highlightbackground=mark_fg, highlightthickness=2)
        mark_box.pack(side="left")
        mark_box.pack_propagate(False)
        tk.Label(mark_box, text=mark, bg=mark_bg, fg=mark_fg, font="Icon").place(
            relx=0.5, rely=0.5, anchor="center")
        text_box = tk.Frame(hero, bg=SURFACE)
        text_box.pack(side="left", padx=(px(12), 0))
        tk.Label(text_box, text=headline, bg=SURFACE, fg=TEXT, font="Headline").pack(anchor="w")
        if cancelled:
            conclusion = ("已写入 %d 行，未处理 %d 行，跳过 %d 行，失败 %d 行（文件共 %d 行）。"
                          "已写入部分已保存，可直接核对或修正后重新导入。"
                          % (ok, self.cancel_count, self.skip_count, self.fail_count, self.total))
        else:
            conclusion = ("共处理 %d 行：%d 行写入系统，%d 行重复跳过，%d 行未导入。"
                          % (self.total, ok, self.skip_count, self.fail_count))
        tk.Label(text_box, text=conclusion, bg=SURFACE, fg=TEXT_2, font="Small").pack(
            anchor="w", pady=(px(2), 0))

        stats = tk.Frame(body, bg=SURFACE)
        stats.pack(fill="x", pady=(px(10), 0))
        if cancelled:
            blocks = [("%d" % ok, "已写入", SUCCESS),
                      ("%d" % self.cancel_count, "未处理", WARNING),
                      ("%d" % self.skip_count, "跳过", TEXT_2),
                      ("%d" % self.fail_count, "失败（需修正）", DANGER)]
        else:
            blocks = [("%d" % ok, "成功导入", SUCCESS),
                      ("%d" % self.skip_count, "重复跳过", WARNING),
                      ("%d" % self.fail_count, "未导入（需修正）", DANGER),
                      ("%d" % self.total, "文件总行数", TEXT)]
        for i, (num, label, color) in enumerate(blocks):
            block = tk.Frame(stats, bg=SUBTLE, highlightbackground=BORDER, highlightthickness=1)
            block.pack(side="left", fill="both", expand=True, padx=(0 if i == 0 else px(8), 0))
            tk.Label(block, text=num, bg=SUBTLE, fg=color, font="Stat").pack(
                anchor="w", padx=px(12), pady=(px(8), 0))
            tk.Label(block, text=label, bg=SUBTLE, fg=TEXT_2, font="Small").pack(
                anchor="w", padx=px(12), pady=(0, px(7)))

        attention = sum(1 for r in self.results
                        if r["action"] in ("失败", "跳过重复", "覆盖更新", "填原因新增"))
        bar = tk.Frame(body, bg=SURFACE)
        bar.pack(fill="x", pady=(px(9), px(5)))
        self.count_label = tk.Label(bar, text="处理明细（%d 行，其中 %d 行需关注）"
                                              % (len(self.results), attention),
                                    bg=SURFACE, fg=TEXT, font="SmallBold")
        self.count_label.pack(side="left")
        self.filter_focus = ttk.Button(bar, text="需关注 %d" % attention, style="Mini.TButton",
                                       command=lambda: self._set_filter("focus"))
        self.filter_focus.pack(side="right")
        self.filter_all = ttk.Button(bar, text="全部 %d" % len(self.results), style="Mini.TButton",
                                     command=lambda: self._set_filter("all"))
        self.filter_all.pack(side="right", padx=(0, px(4)))

        wrap = tk.Frame(body, bg=SURFACE)
        wrap.pack(fill="x")
        cols = ("row", "name", "idcard", "action", "reason")
        self.tree = ttk.Treeview(wrap, columns=cols, show="headings",
                                 height=min(6, max(4, len(self.results))))
        for c, text, w, anchor in (("row", "Excel 行号", 96, "center"), ("name", "姓名", 100, "w"),
                                   ("idcard", "身份证号", 156, "w"), ("action", "处理方式", 92, "center"),
                                   ("reason", "原因 / 说明", 380, "w")):
            self.tree.heading(c, text=text, anchor=anchor)
            self.tree.column(c, width=px(w), anchor=anchor, stretch=(c == "reason"))
        self.tree.tag_configure("pending", background=WARNING_BG)
        self.tree.tag_configure("rejected", background=DANGER_BG)
        sb = ttk.Scrollbar(wrap, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")

        hint = "未导入的行修正后重新导入即可，已导入的行会被识别为重复并自动跳过。"
        if cancelled:
            hint = "已停止导入：已写入的记录保留，未处理的行未写入。可直接再次导入剩余行，重复的行会被跳过。"
        tk.Frame(body, bg=SURFACE).pack(fill="both", expand=True)
        banner(body, "info" if ok or cancelled else "error",
               hint if ok or cancelled else "请先按下方原因修正 Excel，再重新导入。",
               wraplength=px(780)).pack(fill="x", pady=(px(5), 0))

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        ttk.Button(foot, text="导出明细 CSV", style="Secondary.TButton",
                   command=self.export_detail).pack(side="left")
        if cancelled:
            ttk.Button(foot, text="继续导入剩余行", style="Secondary.TButton",
                       command=self.continue_import).pack(side="left", padx=(px(8), 0))
        ttk.Button(foot, text="完成", style="Primary.TButton", command=self._done).pack(side="right")
        self.bind("<Escape>", lambda e: self._done())
        for b in (self.filter_all, self.filter_focus):
            b.configure(style="Mini.TButton")

        self._fill()
        self.geometry("%dx%d" % (px(860), px(700)))
        center_window(self, app.root)
        self.grab_set()

    def _set_filter(self, kind):
        self._filter = kind
        self._fill()

    def _fill(self):
        for item in self.tree.get_children():
            self.tree.delete(item)
        order = {"失败": 0, "跳过重复": 1, "覆盖更新": 2, "填原因新增": 3, "新增": 4, "未处理": 5}
        rows = sorted(self.results, key=lambda r: (order.get(r["action"], 9), r["row"]))
        # 明细只渲染前 CAP 行：几千行全塞进表格会卡住界面，完整明细走「导出明细 CSV」
        cap = 300
        shown = 0
        for r in rows:
            if self._filter == "focus" and r["action"] not in ("失败", "跳过重复", "覆盖更新", "填原因新增"):
                continue
            if shown >= cap:
                break
            shown += 1
            tag = ""
            if r["action"] == "失败":
                tag = "rejected"
            elif r["action"] in ("跳过重复", "未处理"):
                tag = "pending"
            reason = r.get("reason") or r.get("message") or ""
            iid = self.tree.insert("", "end", values=(r["row"], r["name"], r["idcard"],
                                                      r["action"], reason),
                                   tags=(tag,) if tag else ())
            if tag and not getattr(self, "_scrolled", False):
                self._scrolled = True
                self.tree.see(iid)
        total = len(rows) if self._filter == "all" else sum(
            1 for r in rows if r["action"] in ("失败", "跳过重复", "覆盖更新", "填原因新增"))
        if total > cap:
            self.count_label.configure(
                text="处理明细（%d 行，此处显示前 %d 行；完整明细请点「导出明细 CSV」）" % (total, cap))

    def export_detail(self):
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        path = filedialog.asksaveasfilename(
            parent=self, title="保存导入明细", defaultextension=".csv",
            initialfile="导入明细_%s.csv" % stamp, initialdir=get_data_dir(),
            filetypes=[("CSV 文件", "*.csv")])
        if not path:
            return
        try:
            with open(path, "w", encoding="utf-8-sig", newline="") as f:
                w = csv.writer(f)
                w.writerow(["Excel 行号", "姓名", "身份证号", "处理方式", "原因/说明"])
                for r in self.results:
                    w.writerow([r["row"], csv_cell_text(r["name"]), csv_cell_text(r["idcard"]),
                                r["action"], csv_cell_text(r.get("reason") or r.get("message") or "")])
        except OSError as e:
            log_error("导出导入明细", "%s\n%s" % (path, e))
            messagebox.showerror("保存失败", "无法写入文件：\n%s" % e, parent=self)
            return
        self.app.flash("明细已导出：%s" % os.path.basename(path))

    def continue_import(self):
        self.grab_release()
        self.destroy()
        self.app.refresh()
        ImportDialog(self.app, self.path, self.module_key)

    def _done(self):
        self.grab_release()
        self.destroy()
        self.app.refresh()


class ExportDialog(tk.Toplevel):
    """导出范围与格式选择。

    不再用原生菜单（`tk_popup` 在部分 Wine/远程桌面环境下弹不出来），
    改成自绘小窗：无选中时默认「全部」，有选中时可选「仅选中」。
    """

    def __init__(self, app):
        super().__init__(app.root)
        self.app = app
        self.title("导出")
        self.configure(bg=SURFACE)
        self.transient(app.root)
        self.resizable(False, False)

        rows = list(app._filtered or [])
        sel_ids = set(app.tree.selection())
        self.rows_all = rows
        self.rows_sel = [r for r in rows if r["id"] in sel_ids]
        self.scope = tk.StringVar(value="sel" if self.rows_sel else "all")

        body = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(8)))
        body.pack(fill="both", expand=True)
        ttk.Label(body, text="导出当前表", style="Title.TLabel").pack(anchor="w")
        ttk.Label(body, text="当前表共 %d 条记录，已选 %d 条。导出只写文件，不会改动系统里的数据。"
                            % (len(rows), len(self.rows_sel)),
                  style="Hint.TLabel", wraplength=px(430), justify="left").pack(
            anchor="w", pady=(px(8), px(12)))

        def radio(text, value, enabled=True):
            rb = tk.Radiobutton(body, text=text, variable=self.scope, value=value,
                                bg=SURFACE, fg=TEXT if enabled else TEXT_DISABLED,
                                activebackground=SURFACE, activeforeground=TEXT,
                                selectcolor=SURFACE, anchor="w", highlightthickness=0,
                                font="Body", padx=0, pady=px(2))
            if not enabled:
                rb.configure(state="disabled")
            rb.pack(fill="x")
            return rb

        radio("全部 %d 条（含列表未显示的，不受 3000 条显示上限影响）" % len(rows), "all")
        radio("仅选中 %d 条" % len(self.rows_sel), "sel", enabled=bool(self.rows_sel))
        tk.Label(body, text="CSV 可直接用 Excel 打开；以 = + - @ 开头的单元格会自动加 ' 前缀，"
                            "避免被 Excel 当成公式执行（系统里的原值不变）。",
                 bg=SURFACE, fg=TEXT_3, font="Micro", justify="left",
                 wraplength=px(440)).pack(anchor="w", pady=(px(10), 0))

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        ttk.Button(foot, text="导出 Excel（.xlsx）", style="Primary.TButton",
                   command=lambda: self._go("xlsx")).pack(side="right")
        ttk.Button(foot, text="导出 CSV", style="Secondary.TButton",
                   command=lambda: self._go("csv")).pack(side="right", padx=(0, px(8)))
        ttk.Button(foot, text="取消", style="Ghost.TButton",
                   command=self._close).pack(side="left")
        self.bind("<Escape>", lambda e: self._close())
        self.update_idletasks()          # 先让内容排好版，否则 reqheight 偏小、页脚按钮会被裁掉
        self.geometry("%dx%d" % (px(560), self.winfo_reqheight()))
        center_window(self, app.root)
        self.grab_set()

    def _go(self, fmt):
        rows = self.rows_sel if (self.scope.get() == "sel" and self.rows_sel) else self.rows_all
        self._close()
        self.app.export(fmt, rows)

    def _close(self):
        try:
            self.grab_release()
        except Exception:
            pass
        self.destroy()


class AskTextDialog(tk.Toplevel):
    """单行输入窗口，返回字符串或 None。"""

    def __init__(self, parent, title, hint, value="", width=480, validator=None):
        super().__init__(parent)
        self.result = None
        self.validator = validator
        self.title(title)
        self.configure(bg=SURFACE)
        self.transient(parent)
        self.resizable(False, False)
        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(6)))
        head.pack(fill="x")
        ttk.Label(head, text=title, style="Title.TLabel").pack(anchor="w")
        self.hint_label = ttk.Label(head, text=hint, style="Hint.TLabel", justify="left",
                                    wraplength=px(width) - px(50))
        self.hint_label.pack(anchor="w", pady=(px(6), 0))
        body = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(4), px(20), px(4)))
        body.pack(fill="x")
        self.entry = ttk.Entry(body, font="Body")
        self.entry.pack(fill="x")
        self.entry.insert(0, value or "")
        self.error_label = tk.Label(body, text="", bg=SURFACE, fg=DANGER, font="Micro", anchor="w")
        self.error_label.pack(fill="x", pady=(px(4), 0))
        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(8), px(20), px(14)))
        foot.pack(fill="x")
        ttk.Button(foot, text="保存", style="Primary.TButton", command=self.ok).pack(side="right")
        ttk.Button(foot, text="取消", style="Secondary.TButton",
                   command=self.destroy).pack(side="right", padx=(0, px(8)))
        self.bind("<Return>", lambda e: self.ok())
        self.bind("<Escape>", lambda e: self.destroy())
        self.geometry("%dx%d" % (px(width), px(240)))
        center_window(self, parent)
        self.grab_set()
        self.after(80, self.entry.focus_set)

    def set_error(self, text):
        self.error_label.configure(text=text)

    def ok(self):
        text = self.entry.get().strip()
        if self.validator is not None:
            err = self.validator(text)
            if err:
                self.set_error(err)
                self.entry.focus_set()
                return
        self.result = text
        self.destroy()


# --------------------------------------------------------------------------
# 重复项逐行处理窗口
# --------------------------------------------------------------------------
class DupRowDialog(tk.Toplevel):
    """逐行确认重复项的处理方式：跳过 / 覆盖更新 / 填写原因后新增。"""

    def __init__(self, parent, items, default_mode):
        super().__init__(parent)
        self.decisions = {}
        self.confirmed = False      # 只有点「确定」才置 True，点「取消」/Esc 不写入
        self.mode_label = {"skip": "跳过", "update": "覆盖更新", "add": "填原因新增"}
        self.title("逐行处理重复项")
        self.configure(bg=SURFACE)
        self.transient(parent)
        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(14), px(20), px(6)))
        head.pack(fill="x")
        ttk.Label(head, text="逐行处理重复项（%d 行）" % len(items), style="Title.TLabel").pack(anchor="w")
        ttk.Label(head, text="选中若干行后点下方按钮批量设置；需要写明原因时点「设为填原因新增…」。",
                  style="Hint.TLabel").pack(anchor="w", pady=(px(4), 0))

        # 底部按钮先占位，避免表格把页脚挤出窗口
        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(8), px(20), px(14)))
        foot.pack(side="bottom", fill="x")
        ttk.Button(foot, text="取消", style="Secondary.TButton", command=self.destroy).pack(side="right")
        ttk.Button(foot, text="确定", style="Primary.TButton", command=self.ok).pack(side="right", padx=(0, px(8)))

        bar = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(8), px(20), px(4)))
        bar.pack(side="bottom", fill="x")
        ttk.Button(bar, text="设为跳过", style="Secondary.TButton",
                   command=lambda: self._set("skip")).pack(side="left")
        ttk.Button(bar, text="设为覆盖更新", style="Secondary.TButton",
                   command=lambda: self._set("update")).pack(side="left", padx=(px(8), 0))
        ttk.Button(bar, text="设为填原因新增…", style="Secondary.TButton",
                   command=self._set_add).pack(side="left", padx=(px(8), 0))
        ttk.Button(bar, text="全部同第一行", style="Ghost.TButton",
                   command=self._set_all).pack(side="left", padx=(px(8), 0))

        wrap = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(4), px(20), px(4)))
        wrap.pack(fill="both", expand=True)
        cols = ("row", "name", "idcard", "action", "reason")
        self.tree = ttk.Treeview(wrap, columns=cols, show="headings",
                                 height=min(10, max(4, len(items))), selectmode="extended")
        for c, text, w in (("row", "行号", 70), ("name", "姓名", 120), ("idcard", "身份证号", 200),
                           ("action", "处理方式", 120), ("reason", "原因", 320)):
            self.tree.heading(c, text=text)
            self.tree.column(c, width=px(w), anchor="w")
        for it in items:
            self.decisions[it["row"]] = [default_mode, ""]
            self.tree.insert("", "end", iid=str(it["row"]),
                             values=(it["row"], it["name"], it["idcard"],
                                     self.mode_label[default_mode], ""))
        sb = ttk.Scrollbar(wrap, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        sb.pack(side="right", fill="y")
        self.tree.pack(side="left", fill="both", expand=True)
        self.tree.bind("<Double-1>", self._edit_reason)
        self.bind("<Escape>", lambda e: self.destroy())
        self.geometry("%dx%d" % (px(860), px(560)))
        center_window(self, parent)
        self.grab_set()

    def _apply(self, rows, mode, reason=""):
        for row in rows:
            self.decisions[row] = [mode, reason]
            self.tree.item(str(row), values=(row, self.tree.set(str(row), "name"),
                                             self.tree.set(str(row), "idcard"),
                                             self.mode_label[mode], reason))

    def _set(self, mode):
        rows = [int(i) for i in self.tree.selection()]
        if not rows:
            return
        self._apply(rows, mode)

    def _set_add(self):
        rows = [int(i) for i in self.tree.selection()]
        if not rows:
            return
        dlg = AskTextDialog(self, "填写重复录入原因",
                            "这些人员在系统中已存在。继续新增必须在备注中写明原因。")
        self.wait_window(dlg)
        if dlg.result:
            self._apply(rows, "add", dlg.result)

    def _edit_reason(self, event=None):
        row = self.tree.identify_row(event.y) if event else ""
        if not row:
            return
        dlg = AskTextDialog(self, "填写重复录入原因",
                            "第 %s 行：在备注中写明继续新增的原因。" % row)
        self.wait_window(dlg)
        if dlg.result:
            self._apply([int(row)], "add", dlg.result)

    def _set_all(self):
        first = self.tree.get_children()
        if not first:
            return
        mode, reason = self.decisions[int(first[0])]
        self._apply([int(i) for i in self.tree.get_children()], mode, reason)

    def ok(self):
        for row, (mode, reason) in self.decisions.items():
            if mode == "add" and not reason.strip():
                self.banner_show("第 %d 行选择了「填原因新增」，请填写原因。" % row)
                return
        self.confirmed = True
        self.destroy()

    def banner_show(self, text):
        box = banner(self, "error", text, wraplength=px(780))
        box.pack(fill="x", padx=px(20), pady=(0, px(4)))
        self.after(3000, box.destroy)

# --------------------------------------------------------------------------
# 新建表 / 表管理
# --------------------------------------------------------------------------
class NewTableDialog(tk.Toplevel):
    def __init__(self, app):
        super().__init__(app.root)
        self.app = app
        self.store = app.store
        self.draft = [{"name": "姓名", "type": "text", "required": True, "options": ""},
                      {"name": "身份证号", "type": "text", "required": False, "options": ""},
                      {"name": "备注", "type": "textarea", "required": False, "options": ""}]
        self.rows = []
        self.title("新建表")
        self.configure(bg=SURFACE)
        self.transient(app.root)
        self.resizable(False, True)

        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(6)))
        head.pack(fill="x")
        ttk.Label(head, text="新建一张表", style="Title.TLabel").pack(anchor="w")
        ttk.Label(head, text="给表起个名字并定义字段；建好后会出现在顶部页签，与已有表并列切换。",
                  style="Hint.TLabel").pack(anchor="w", pady=(px(4), 0))

        top = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(6), px(20), px(4)))
        top.pack(fill="x")
        top.columnconfigure(1, weight=1)
        label_row = tk.Frame(top, bg=SURFACE)
        label_row.grid(row=0, column=0, sticky="w", padx=(0, px(10)))
        tk.Label(label_row, text="表名", bg=SURFACE, fg=TEXT_2, font="Small").pack(side="left")
        tk.Label(label_row, text="＊", bg=SURFACE, fg=DANGER, font="Small").pack(side="left")
        self.name_entry = ttk.Entry(top, font="Body")
        self.name_entry.grid(row=0, column=1, sticky="ew")
        self.name_error = tk.Label(top, text="", bg=SURFACE, fg=DANGER, font="Micro", anchor="w")
        self.name_error.grid(row=1, column=1, sticky="w", pady=(px(2), 0))
        tk.Label(top, text="最多 20 个字；创建后仍可在「表管理」中重命名，不影响已录入的数据。",
                 bg=SURFACE, fg=TEXT_3, font="Micro", anchor="w").grid(
            row=2, column=0, columnspan=2, sticky="w", pady=(px(2), 0))

        info_wrap = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(6), px(20), px(2)))
        info_wrap.pack(fill="x")
        banner(info_wrap, "info", "字段顺序即表格列顺序。建议保留「姓名」并新增「身份证号」："
                                  "导入查重依赖这两个字段名（「学生姓名」也能识别）。",
               wraplength=px(660)).pack(fill="x")

        body = ScrollFrame(self, height=px(340), width=px(680))
        body.pack(fill="both", expand=True, padx=px(20), pady=(px(8), 0))
        self.list_frame = ttk.Frame(body.inner, style="Card.TFrame")
        self.list_frame.pack(fill="both", expand=True)

        self.banner_box = BannerBox(self, wraplength=px(660))
        self.banner_box.pack(fill="x", padx=px(20), pady=(px(6), 0))

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        ttk.Button(foot, text="＋ 添加字段", style="Ghost.TButton", command=self.add_field).pack(side="left")
        ttk.Button(foot, text="创建", style="Primary.TButton",
                   command=self.create).pack(side="right")
        ttk.Button(foot, text="取消", style="Secondary.TButton",
                   command=self.destroy).pack(side="right", padx=(0, px(8)))

        self._render()
        self.bind("<Escape>", lambda e: self.destroy())
        self.geometry("%dx%d" % (px(720), px(680)))
        center_window(self, app.root)
        self.grab_set()
        self.after(80, self.name_entry.focus_set)

    def _sync(self):
        for i, row in enumerate(self.rows):
            if i >= len(self.draft):
                break
            self.draft[i]["name"] = row["name"].get().strip()
            self.draft[i]["type"] = LABEL_TYPE.get(row["type"].get(), "text")
            self.draft[i]["required"] = bool(row["required"].get())
            opt_w = row.get("options")
            self.draft[i]["options"] = "" if opt_w is None else opt_w.get().replace("，", ",")

    def _render(self):
        for child in self.list_frame.winfo_children():
            child.destroy()
        self.rows = []
        head = tk.Frame(self.list_frame, bg=SUBTLE)
        head.grid(row=0, column=0, sticky="ew")
        head.columnconfigure(0, weight=1)
        head.columnconfigure(1, minsize=px(150))
        head.columnconfigure(2, minsize=px(56))
        head.columnconfigure(3, minsize=px(120))
        for col, text in ((0, "字段名称"), (1, "类型"), (2, "必填"), (3, "排序 / 删除")):
            tk.Label(head, text=text, bg=SUBTLE, fg=TEXT_2, font="SmallBold").grid(
                row=0, column=col, sticky="w", padx=px(8), pady=px(7))

        for i, item in enumerate(self.draft):
            rowf = tk.Frame(self.list_frame, bg=SURFACE)
            rowf.grid(row=i + 1, column=0, sticky="ew")
            rowf.columnconfigure(0, weight=1)
            rowf.columnconfigure(1, minsize=px(150))
            rowf.columnconfigure(2, minsize=px(56))
            rowf.columnconfigure(3, minsize=px(120))
            name = ttk.Entry(rowf, font="Body")
            name.insert(0, item["name"])
            name.grid(row=0, column=0, sticky="ew", padx=(px(6), px(6)), pady=px(3))
            type_box = ttk.Combobox(rowf, values=[lbl for _, lbl in FIELD_TYPES], state="readonly",
                                    font="Body", width=12)
            type_box.set(TYPE_LABEL.get(item["type"], "单行文本"))
            type_box.grid(row=0, column=1, sticky="ew", padx=px(4), pady=px(5))
            type_box.bind("<<ComboboxSelected>>", lambda e, i=i: self._change_type(i))
            req = tk.BooleanVar(value=item["required"])
            CheckBox(rowf, req).grid(row=0, column=2, sticky="w", padx=(px(18), px(4)))
            tools = tk.Frame(rowf, bg=SURFACE)
            tools.grid(row=0, column=3, sticky="e", padx=(0, px(6)))
            up = ttk.Button(tools, text="上移", width=4, style="Mini.TButton",
                            command=lambda i=i: self.move(i, -1))
            down = ttk.Button(tools, text="下移", width=4, style="Mini.TButton",
                              command=lambda i=i: self.move(i, 1))
            dele = ttk.Button(tools, text="×", width=2, style="MiniDanger.TButton",
                              command=lambda i=i: self.remove(i))
            up.pack(side="left")
            down.pack(side="left", padx=px(4))
            dele.pack(side="left")
            if i == 0:
                up.state(["disabled"])
            if i == len(self.draft) - 1:
                down.state(["disabled"])
            options = None
            if item["type"] == "select":
                opt_wrap = tk.Frame(rowf, bg=SURFACE)
                opt_wrap.columnconfigure(1, weight=1)
                tk.Label(opt_wrap, text="下拉选项（英文逗号分隔）", bg=SURFACE, fg=TEXT_3,
                         font="Micro").grid(row=0, column=0, sticky="w")
                options = ttk.Entry(opt_wrap, font="Body")
                options.insert(0, item.get("options") or "")
                options.grid(row=0, column=1, sticky="ew", padx=(px(6), px(6)))
                opt_wrap.grid(row=1, column=0, columnspan=4, sticky="ew", padx=(px(6), px(6)),
                              pady=(0, px(6)))
            self.rows.append({"name": name, "type": type_box, "required": req, "options": options})
            tk.Frame(self.list_frame, bg=BORDER, height=1).grid(row=i + 1, column=0, sticky="sew")

    def _change_type(self, i):
        self._sync()
        self._render()

    def add_field(self):
        self._sync()
        self.draft.append({"name": "", "type": "text", "required": False, "options": ""})
        self._render()
        self.rows[-1]["name"].focus_set()

    def move(self, i, delta):
        self._sync()
        j = i + delta
        if 0 <= j < len(self.draft):
            self.draft[i], self.draft[j] = self.draft[j], self.draft[i]
            self._render()

    def remove(self, i):
        self._sync()
        if len(self.draft) <= 1:
            self.banner_box.show("error", "至少要保留一个字段，不能删除最后一个。")
            return
        self.draft.pop(i)
        self._render()

    def create(self):
        self._sync()
        name = self.name_entry.get().strip()
        self.name_error.configure(text="")
        if not name:
            self.name_error.configure(text="表名不能为空，请填写。")
            self.name_entry.focus_set()
            return
        if len(name) > 20:
            self.name_error.configure(text="表名最多 20 个字（当前 %d 个）。" % len(name))
            self.name_entry.focus_set()
            return
        fields = []
        for d in self.draft:
            if not d["name"]:
                self.banner_box.show("error", "有字段名称为空，请补全后再创建。")
                return
            item = {"name": d["name"], "type": d["type"], "required": d["required"]}
            if d["type"] == "select":
                item["options"] = [o.strip() for o in (d.get("options") or "").split(",") if o.strip()]
                if not item["options"]:
                    self.banner_box.show("error", "「%s」是下拉选择，请填写至少一个选项。" % d["name"])
                    return
            fields.append(item)
        if len({f["name"] for f in fields}) != len(fields):
            self.banner_box.show("error", "字段名称不能重复，请修改重复的字段名。")
            return
        try:
            key = self.store.create_table(name, fields)
        except ValueError as e:
            self.name_error.configure(text=str(e))
            return
        except OSError as e:
            log_error("新建表", "%s\n%s" % (name, e))
            self.banner_box.show("error", "没有保存成功，原数据未改变：写入数据文件失败（%s）。"
                                          "请检查磁盘空间或数据目录权限。" % e)
            return
        self.destroy()
        self.app.on_table_changed(key, "已新建表「%s」" % name)


class TableManageDialog(tk.Toplevel):
    def __init__(self, app):
        super().__init__(app.root)
        self.app = app
        self.store = app.store
        self.title("表管理")
        self.configure(bg=SURFACE)
        self.transient(app.root)
        self.resizable(False, False)
        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(6)))
        head.pack(fill="x")
        head.columnconfigure(0, weight=1)
        ttk.Label(head, text="表管理", style="Title.TLabel").grid(row=0, column=0, sticky="w")
        ttk.Button(head, text="＋ 新建表", style="Primary.TButton",
                   command=self.create).grid(row=0, column=1, sticky="e")
        ttk.Label(head, text="内置三张表只能改名，不能删除；自定义表可以重命名或删除。",
                  style="Hint.TLabel").grid(row=1, column=0, columnspan=2, sticky="w", pady=(px(4), 0))

        wrap = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(8), px(20), px(4)))
        wrap.pack(fill="both", expand=True)
        self.tree = ttk.Treeview(wrap, columns=("name", "kind", "fields", "count"),
                                 show="headings", height=8, selectmode="browse")
        for c, text, w, anchor in (("name", "表名", 300, "w"), ("kind", "类型", 100, "w"),
                                   ("fields", "字段数", 80, "e"), ("count", "记录数", 80, "e")):
            self.tree.heading(c, text=text, anchor=anchor)
            self.tree.column(c, width=px(w), anchor=anchor, stretch=(c == "name"))
        sb = ttk.Scrollbar(wrap, orient="vertical", command=self.tree.yview)
        self.tree.configure(yscrollcommand=sb.set)
        self.tree.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")
        self.tree.bind("<Double-1>", lambda e: self.rename())
        self.tree.bind("<<TreeviewSelect>>", lambda e: self._update_state())

        self.note = tk.Label(self, text="", bg=SURFACE, fg=TEXT_3, font="Small",
                             justify="left", anchor="w", wraplength=px(600))
        self.note.pack(fill="x", padx=px(20), pady=(px(4), 0))

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        self.rename_btn = ttk.Button(foot, text="重命名…", style="Secondary.TButton", command=self.rename)
        self.rename_btn.pack(side="left")
        self.delete_btn = ttk.Button(foot, text="删除表", style="Danger.TButton", command=self.delete)
        self.delete_btn.pack(side="left", padx=(px(8), 0))
        ttk.Button(foot, text="关闭", style="Secondary.TButton", command=self.destroy).pack(side="right")

        self._fill()
        self.bind("<Escape>", lambda e: self.destroy())
        self.geometry("%dx%d" % (px(680), px(500)))
        center_window(self, app.root)
        self.grab_set()

    def _fill(self):
        for i in self.tree.get_children():
            self.tree.delete(i)
        for key, name in self.store.modules():
            self.tree.insert("", "end", iid=key,
                             values=(name, "内置表" if self.store.is_builtin(key) else "自定义表",
                                     len(self.store.mod_fields(key)), self.store.count(key)))
        children = self.tree.get_children()
        if children:
            self.tree.selection_set(children[0])
        self._update_state()

    def _selected(self):
        sel = self.tree.selection()
        return sel[0] if sel else None

    def _update_state(self):
        key = self._selected()
        if not key:
            self.rename_btn.state(["disabled"])
            self.delete_btn.state(["disabled"])
            self.note.configure(text="请选择一张表。")
            return
        self.rename_btn.state(["!disabled"])
        if self.store.is_builtin(key):
            self.delete_btn.state(["disabled"])
            self.note.configure(text="已选中「%s」（内置表）：只能重命名，不能删除。"
                                     % self.store.label(key))
        else:
            self.delete_btn.state(["!disabled"])
            self.note.configure(text="已选中「%s」：删除前会自动备份数据文件，"
                                     "但删除本身不能撤销。" % self.store.label(key))

    def create(self):
        self.destroy()
        NewTableDialog(self.app)

    def rename(self):
        key = self._selected()
        if not key:
            return
        errors = {}

        def check(text):
            if not text:
                return "表名不能为空，请填写。"
            if len(text) > 20:
                return "表名最多 20 个字（当前 %d 个）。" % len(text)
            try:
                self.store.rename_table(key, text)
            except ValueError as e:
                return str(e)
            except OSError as e:
                log_error("重命名表", "%s\n%s" % (text, e))
                return "没有保存成功，原数据未改变：写入数据文件失败（%s）" % e
            return ""

        dlg = AskTextDialog(self, "重命名表", "只改显示名，不影响字段和已有数据。",
                            self.store.label(key), validator=check)
        self.wait_window(dlg)
        if not dlg.result:
            return
        self._fill()
        self.app.on_table_changed(self.store.active, "表名已更新")

    def delete(self):
        key = self._selected()
        if not key:
            return
        name = self.store.label(key)
        if self.store.is_builtin(key):
            return
        n = self.store.count(key)
        backup_name = self.store.delete_backup_name(key)
        # 第一次：只说风险，默认按钮是「取消」
        ok = ConfirmDialog.ask(
            self, "删除表「%s」？" % name,
            "「%s」下的 %d 条记录会一并删除，删除后无法恢复。\n"
            "如果只是名字不合适，建议用「重命名」。\n\n"
            "继续后还会再确认一次。" % (name, n),
            ok_text="继续", danger=True, width=460)
        if not ok:
            return
        # 第二次：明确写出「备份文件名 + 不可撤销」，默认按钮仍是「否」
        ok = ConfirmDialog.ask(
            self, "再次确认：永久删除「%s」" % name,
            "将删除表「%s」及其 %d 条记录，此操作不可撤销。\n\n"
            "删除前会自动写入独立备份：\n%s\n"
            "（备份不会被之后的保存覆盖，需要恢复时可在数据目录里找到它。）\n\n"
            "确定要删除吗？" % (name, n, backup_name),
            ok_text="确认删除", cancel_text="否，保留", danger=True, width=480)
        if not ok:
            return
        try:
            info = self.store.delete_table(key, backup_name=backup_name)
        except ValueError as e:
            messagebox.showwarning("无法删除", str(e), parent=self)
            return
        except OSError as e:
            log_error("删除表", "%s\n%s" % (key, e))
            messagebox.showerror("无法删除", "写入数据文件失败，原数据未改变：\n%s" % e, parent=self)
            return
        self._fill()
        msg = "已删除表「%s」" % name
        if info.get("backup"):
            msg += "，备份 %s" % info["backup"]
        self.app.on_table_changed(self.store.active, msg)


# --------------------------------------------------------------------------
# 数据目录设置窗口
# --------------------------------------------------------------------------
class SettingsDialog(tk.Toplevel):
    def __init__(self, app):
        super().__init__(app.root)
        self.app = app
        self.title("设置")
        self.configure(bg=SURFACE)
        self.transient(app.root)
        self.resizable(False, False)

        total = sum(app.store.count(k) for k in app.store.module_order())
        tables = len(app.store.module_order())
        head = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(16), px(20), px(6)))
        head.pack(fill="x")
        ttk.Label(head, text="设置 · 数据目录", style="Title.TLabel").pack(anchor="w")
        ttk.Label(head, text="数据（含备份文件、日志）保存在下面的目录中，可以改到 D 盘等任意可写位置。",
                  style="Hint.TLabel", wraplength=px(600)).pack(anchor="w", pady=(px(4), 0))

        body = ttk.Frame(self, style="Card.TFrame", padding=(px(20), px(6), px(20), px(4)))
        body.pack(fill="x")
        body.columnconfigure(0, weight=1)
        tk.Label(body, text="当前数据目录", bg=SURFACE, fg=TEXT_2, font="Small").grid(
            row=0, column=0, sticky="w")
        self.path_var = tk.StringVar(value=get_data_dir())
        entry = ttk.Entry(body, textvariable=self.path_var, font="Body")
        entry.grid(row=1, column=0, sticky="ew", pady=(px(6), 0))
        ttk.Button(body, text="浏览…", style="Secondary.TButton",
                   command=self.browse).grid(row=1, column=1, padx=(px(8), 0), pady=(px(6), 0))

        banner(body, "info",
               "当前共 %d 张表、%d 条记录。切换目录时会把 data.json（含备份与日志）复制到新目录，"
               "原目录文件保留，并在原目录生成 data.before-move-时间.json 备份。"
               % (tables, total), wraplength=px(600)).grid(
            row=2, column=0, columnspan=2, sticky="ew", pady=(px(12), 0))

        self.banner_box = BannerBox(self, wraplength=px(600))
        self.banner_box.pack(fill="x", padx=px(20), pady=(px(8), 0))

        foot = ttk.Frame(self, style="Footer.TFrame", padding=(px(20), px(10), px(20), px(14)))
        foot.pack(fill="x")
        self.apply_btn = ttk.Button(foot, text="应用并迁移", style="Primary.TButton", command=self.apply)
        self.apply_btn.pack(side="right")
        ttk.Button(foot, text="取消", style="Secondary.TButton",
                   command=self.destroy).pack(side="right", padx=(0, px(8)))

        self.bind("<Escape>", lambda e: self.destroy())
        self.geometry("%dx%d" % (px(660), px(300)))
        center_window(self, app.root)
        self.grab_set()

    def browse(self):
        initial = self.path_var.get() if os.path.isdir(self.path_var.get()) else default_data_dir()
        chosen = filedialog.askdirectory(parent=self, title="选择数据存放目录", initialdir=initial)
        if chosen:
            self.path_var.set(os.path.abspath(chosen))

    def apply(self):
        target = self.path_var.get().strip()
        ok, target_abs, err = check_target_dir(target)
        if not ok:
            self.banner_box.show("error", err.replace("\n", " ") + " 当前数据目录保持不变。")
            self.path_var.set(get_data_dir())
            return
        if same_path(target_abs, get_data_dir()):
            self.banner_box.show("info", "该目录就是当前数据目录，无需迁移。")
            return
        dst = os.path.join(target_abs, "data.json")
        if os.path.exists(dst):
            proceed = ConfirmDialog.ask(
                self, "目标目录已有数据文件",
                "目标目录中已存在 data.json：\n%s\n\n继续将覆盖该文件（覆盖前会自动备份为 "
                "data.json.overwritten-时间.json）。建议选择空文件夹。" % dst,
                ok_text="继续迁移")
            if not proceed:
                return
        self.apply_btn.state(["disabled"])
        self.apply_btn.configure(text="正在迁移…")
        self.update_idletasks()
        try:
            ok2, info, count = migrate_data_dir(self.app.store, target_abs)
        except Exception as e:
            log_error("数据目录迁移", str(e))
            ok2, info, count = False, "迁移过程出错：%s" % e, 0
        self.apply_btn.state(["!disabled"])
        self.apply_btn.configure(text="应用并迁移")
        if not ok2:
            self.banner_box.show("error", info.replace("\n", " ") + " 当前数据目录保持不变。")
            return
        self.destroy()
        self.app.after_dir_change()
        messagebox.showinfo(
            "迁移完成",
            "已迁移 %d 条记录（含自定义表）到：\n%s\n\n迁移前备份：\n%s\n\n"
            "原目录中的文件已保留（未删除）。下次启动会自动使用新目录。"
            % (count, target_abs, info), parent=self.app.root)


# --------------------------------------------------------------------------
# 主窗口
# --------------------------------------------------------------------------
class App:
    def __init__(self, root, store, notice=""):
        self.root = root
        self.store = store
        self.keyword = tk.StringVar()
        self.scope = tk.StringVar()
        self.path_var = tk.StringVar()
        self._timer = None
        self._flash_timer = None
        self._filtered = []
        self._tab_sig = None
        self._busy = False
        self._import_dialog = None

        self._setup_style()
        self._build()
        self.refresh()
        self._update_path_label()
        root.report_callback_exception = self._report_exception
        if store.note:
            self.root.after(400, lambda: messagebox.showinfo("数据升级提示", store.note, parent=self.root))
        if notice:
            self.root.after(600, lambda: messagebox.showwarning("数据目录提示", notice, parent=self.root))

    # ---- 异常兜底 ----
    def _report_exception(self, exc, val, tb):
        detail = "".join(traceback.format_exception(exc, val, tb))
        log_error("界面操作", detail)
        text = str(val).strip() if isinstance(val, (ValueError, OSError)) else ""
        messagebox.showerror(
            "操作没有完成",
            (text + "\n\n" if text else "这一步没有执行成功，程序可以继续使用。\n\n")
            + "详细信息已记录到数据目录的 error.log，可发给技术支持查看。",
            parent=self.root)

    # ---- 样式 ----
    def _setup_style(self):
        global SCALE
        try:
            SCALE = max(1.0, round(float(self.root.tk.call("tk", "scaling")) / 1.333, 2))
        except Exception:
            SCALE = 1.0
        setup_named_fonts(self.root)
        st = ttk.Style(self.root)
        st.theme_use("clam")
        st.configure(".", background=CANVAS, foreground=TEXT, font="Body")
        st.configure("TFrame", background=CANVAS)
        st.configure("Card.TFrame", background=SURFACE)
        st.configure("Surface.TFrame", background=SURFACE)
        st.configure("Footer.TFrame", background=SUBTLE)
        st.configure("TLabel", background=CANVAS, foreground=TEXT, font="Body")
        st.configure("Card.TLabel", background=SURFACE, foreground=TEXT, font="Body")
        st.configure("Title.TLabel", background=SURFACE, foreground=TEXT, font="Title")
        st.configure("Headline.TLabel", background=SURFACE, foreground=TEXT, font="Headline")
        st.configure("Section.TLabel", background=SURFACE, foreground=TEXT, font="SmallBold")
        st.configure("Hint.TLabel", background=SURFACE, foreground=TEXT_3, font="Small")
        st.configure("Muted.TLabel", background=SURFACE, foreground=TEXT_3, font="Small")
        st.configure("Field.TLabel", background=SURFACE, foreground=TEXT_2, font="Small")
        st.configure("Error.TLabel", background=SURFACE, foreground=DANGER, font="Micro")
        st.configure("Path.TLabel", background=SUBTLE, foreground=TEXT_3, font="Mono")
        st.configure("Status.TLabel", background=SUBTLE, foreground=TEXT_3, font="Micro")

        st.configure("TButton", font="Body", padding=(px(12), px(5)), borderwidth=1, relief="flat",
                     background=SURFACE, foreground=TEXT, bordercolor=BORDER_STRONG,
                     lightcolor=SURFACE, darkcolor=SURFACE, focusthickness=0)
        st.configure("Primary.TButton", font="BodyBold", padding=(px(14), px(6)),
                     background=PRIMARY, foreground=SURFACE, bordercolor=PRIMARY,
                     lightcolor=PRIMARY, darkcolor=PRIMARY, focusthickness=0)
        st.map("Primary.TButton",
               background=[("disabled", PRIMARY_DISABLED), ("pressed", PRIMARY_ACTIVE), ("active", PRIMARY_HOVER)],
               bordercolor=[("disabled", PRIMARY_DISABLED), ("pressed", PRIMARY_ACTIVE), ("active", PRIMARY_HOVER)],
               lightcolor=[("disabled", PRIMARY_DISABLED), ("pressed", PRIMARY_ACTIVE), ("active", PRIMARY_HOVER)],
               darkcolor=[("disabled", PRIMARY_DISABLED), ("pressed", PRIMARY_ACTIVE), ("active", PRIMARY_HOVER)],
               foreground=[("disabled", SURFACE)])
        st.configure("Secondary.TButton", font="Body", padding=(px(14), px(6)),
                     background=SURFACE, foreground=TEXT, bordercolor=BORDER_STRONG,
                     lightcolor=SURFACE, darkcolor=SURFACE, focusthickness=0)
        st.map("Secondary.TButton",
               background=[("disabled", SURFACE), ("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               foreground=[("disabled", TEXT_DISABLED)],
               bordercolor=[("disabled", BORDER), ("active", BORDER_STRONG)],
               lightcolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               darkcolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)])
        st.configure("Danger.TButton", font="Body", padding=(px(14), px(6)),
                     background=SURFACE, foreground=DANGER, bordercolor=BORDER_STRONG,
                     lightcolor=SURFACE, darkcolor=SURFACE, focusthickness=0)
        st.map("Danger.TButton",
               background=[("disabled", SURFACE), ("pressed", DANGER_BG), ("active", HOVER_SOFT)],
               foreground=[("disabled", TEXT_DISABLED)],
               bordercolor=[("disabled", BORDER), ("active", DANGER_BORDER)],
               lightcolor=[("pressed", DANGER_BG), ("active", HOVER_SOFT)],
               darkcolor=[("pressed", DANGER_BG), ("active", HOVER_SOFT)])
        st.configure("DangerSolid.TButton", font="BodyBold", padding=(px(14), px(6)),
                     background=DANGER, foreground=SURFACE, bordercolor=DANGER,
                     lightcolor=DANGER, darkcolor=DANGER, focusthickness=0)
        st.map("DangerSolid.TButton",
               background=[("active", DANGER), ("pressed", DANGER), ("disabled", PRIMARY_DISABLED)],
               bordercolor=[("active", DANGER), ("pressed", DANGER), ("disabled", PRIMARY_DISABLED)],
               lightcolor=[("active", DANGER), ("pressed", DANGER), ("disabled", PRIMARY_DISABLED)],
               darkcolor=[("active", DANGER), ("pressed", DANGER), ("disabled", PRIMARY_DISABLED)])
        st.configure("Ghost.TButton", font="Body", padding=(px(8), px(6)), borderwidth=0,
                     background=SURFACE, foreground=TEXT_2, focusthickness=0,
                     bordercolor=SURFACE, lightcolor=SURFACE, darkcolor=SURFACE)
        st.map("Ghost.TButton",
               background=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               foreground=[("disabled", TEXT_DISABLED), ("active", TEXT)],
               bordercolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               lightcolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               darkcolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)])
        st.configure("GhostPrimary.TButton", font="BodyBold", padding=(px(8), px(6)), borderwidth=0,
                     background=SURFACE, foreground=PRIMARY, focusthickness=0,
                     bordercolor=SURFACE, lightcolor=SURFACE, darkcolor=SURFACE)
        st.map("GhostPrimary.TButton",
               background=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               foreground=[("disabled", TEXT_DISABLED), ("active", PRIMARY_HOVER)],
               bordercolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               lightcolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               darkcolor=[("pressed", PRESS_SOFT), ("active", HOVER_SOFT)])
        st.configure("Link.TButton", font="Small", padding=(px(4), px(2)), borderwidth=0,
                     background=SUBTLE, foreground=PRIMARY, focusthickness=0,
                     bordercolor=SUBTLE, lightcolor=SUBTLE, darkcolor=SUBTLE)
        st.map("Link.TButton", foreground=[("active", PRIMARY_HOVER)],
               background=[("active", SUBTLE), ("pressed", SUBTLE)],
               bordercolor=[("active", SUBTLE)], lightcolor=[("active", SUBTLE)],
               darkcolor=[("active", SUBTLE)])
        st.configure("Mini.TButton", font="Small", padding=(px(4), px(1)), borderwidth=1,
                     background=SUBTLE, foreground=TEXT_2, bordercolor=BORDER_STRONG,
                     lightcolor=SUBTLE, darkcolor=SUBTLE, focusthickness=0)
        st.map("Mini.TButton",
               background=[("disabled", SURFACE), ("pressed", PRESS_SOFT), ("active", HOVER_SOFT)],
               foreground=[("disabled", TEXT_DISABLED)],
               bordercolor=[("disabled", BORDER)],
               lightcolor=[("active", HOVER_SOFT)], darkcolor=[("active", HOVER_SOFT)])
        st.configure("MiniDanger.TButton", font="Small", padding=(px(4), px(1)), borderwidth=1,
                     background=SURFACE, foreground=DANGER, bordercolor=BORDER_STRONG,
                     lightcolor=SURFACE, darkcolor=SURFACE, focusthickness=0)
        st.map("MiniDanger.TButton", background=[("pressed", DANGER_BG), ("active", HOVER_SOFT)],
               bordercolor=[("active", DANGER_BORDER)],
               lightcolor=[("active", HOVER_SOFT)], darkcolor=[("active", HOVER_SOFT)])

        st.configure("TEntry", font="Body", fieldbackground=SURFACE, foreground=TEXT,
                     bordercolor=BORDER_STRONG, lightcolor=BORDER_STRONG, darkcolor=BORDER_STRONG,
                     padding=(px(8), px(5)), insertcolor=TEXT)
        st.map("TEntry",
               bordercolor=[("invalid", DANGER), ("focus", PRIMARY)],
               lightcolor=[("invalid", DANGER), ("focus", PRIMARY)],
               darkcolor=[("invalid", DANGER), ("focus", PRIMARY)],
               fieldbackground=[("disabled", SUBTLE), ("readonly", SUBTLE)],
               foreground=[("disabled", TEXT_DISABLED), ("readonly", TEXT_2)])
        st.configure("TCombobox", font="Body", fieldbackground=SURFACE, background=SURFACE,
                     foreground=TEXT, bordercolor=BORDER_STRONG, arrowcolor=TEXT_3,
                     padding=(px(8), px(5)), lightcolor=SURFACE, darkcolor=SURFACE)
        st.map("TCombobox",
               fieldbackground=[("readonly", SURFACE), ("disabled", SUBTLE)],
               bordercolor=[("focus", PRIMARY)],
               foreground=[("disabled", TEXT_DISABLED)])
        st.configure("TCheckbutton", background=SURFACE, foreground=TEXT, font="Body",
                     focuscolor=SURFACE, indicatorcolor=SURFACE)
        st.map("TCheckbutton", background=[("active", SURFACE)],
               indicatorcolor=[("selected", PRIMARY)])

        st.configure("Treeview", background=SURFACE, fieldbackground=SURFACE, foreground=TEXT,
                     rowheight=px(32), borderwidth=0, font="Body")
        try:
            st.layout("Treeview", [("Treeview.treearea", {"sticky": "nswe"})])
        except Exception:
            pass
        st.configure("Treeview.Heading", background=SUBTLE, foreground=TEXT_2, font="SmallBold",
                     relief="flat", borderwidth=0, padding=(px(12), px(6)))
        st.map("Treeview.Heading", background=[("active", PRESS_SOFT)])
        st.map("Treeview", background=[("selected", ROW_SELECTED)],
               foreground=[("selected", TEXT)])

        st.configure("Vertical.TScrollbar", background=BORDER_STRONG, troughcolor=SUBTLE,
                     bordercolor=SUBTLE, arrowcolor=TEXT_3, width=px(10))
        st.configure("Horizontal.TScrollbar", background=BORDER_STRONG, troughcolor=SUBTLE,
                     bordercolor=SUBTLE, arrowcolor=TEXT_3)
        try:
            st.layout("Vertical.TScrollbar", [
                ("Vertical.Scrollbar.trough", {"sticky": "ns", "children": [
                    ("Vertical.Scrollbar.thumb", {"expand": "1", "sticky": "nswe"})]})])
            st.layout("Horizontal.TScrollbar", [
                ("Horizontal.Scrollbar.trough", {"sticky": "ew", "children": [
                    ("Horizontal.Scrollbar.thumb", {"expand": "1", "sticky": "nswe"})]})])
        except Exception:
            pass
        st.configure("Primary.Horizontal.TProgressbar", background=PRIMARY, troughcolor=PRIMARY_TINT,
                     bordercolor=PRIMARY_BORDER, lightcolor=PRIMARY, darkcolor=PRIMARY,
                     thickness=px(6))

    # ---- 界面 ----
    def _build(self):
        root = self.root
        root.title("%s %s" % (APP_NAME, APP_VERSION))
        root.geometry("%dx%d" % (px(1160), px(740)))
        root.minsize(px(980), px(620))
        root.configure(bg=CANVAS)
        try:
            icon = resource_path(os.path.join("assets", "app.ico"))
            if os.path.exists(icon):
                root.iconbitmap(default=icon)
        except Exception:
            pass

        self.tabbar = TabBar(root, on_select=self.switch_module, on_new=self.new_table,
                             on_tables=self.manage_tables, on_fields=self.manage_fields,
                             on_settings=self.open_settings)
        self.tabbar.pack(side="top", fill="x")

        toolbar = tk.Frame(root, bg=SURFACE, height=px(53))
        toolbar.pack(side="top", fill="x")
        toolbar.pack_propagate(False)
        bar = ttk.Frame(toolbar, style="Surface.TFrame")
        bar.pack(fill="both", expand=True, padx=px(16), pady=px(10))

        self.add_btn = ttk.Button(bar, text="＋ 新增记录", style="Primary.TButton", command=self.add_record)
        self.add_btn.pack(side="left")
        self.edit_btn = ttk.Button(bar, text="编辑", style="Secondary.TButton", command=self.edit_selected)
        self.edit_btn.pack(side="left", padx=(px(8), 0))
        self.del_btn = ttk.Button(bar, text="删除", style="Danger.TButton", command=self.delete_selected)
        self.del_btn.pack(side="left", padx=(px(8), 0))
        tk.Frame(bar, bg=BORDER, width=1, height=px(20)).pack(side="left", padx=px(12))
        self.import_btn = ttk.Button(bar, text="导入 Excel", style="Secondary.TButton",
                                     command=self.import_data)
        self.import_btn.pack(side="left")
        self.template_btn = ttk.Button(bar, text="下载模板", style="Secondary.TButton",
                                       command=self.download_template)
        self.template_btn.pack(side="left", padx=(px(8), 0))
        self.export_btn = ttk.Button(bar, text="导出", style="Secondary.TButton",
                                     command=self.export_menu)
        self.export_btn.pack(side="left", padx=(px(8), 0))

        search = tk.Frame(bar, bg=SURFACE)
        search.pack(side="right")
        self.scope_box = ttk.Combobox(search, textvariable=self.scope, state="readonly",
                                      width=10, font="Body")
        self.scope_box.pack(side="right", padx=(px(8), 0))
        self.scope_box.bind("<<ComboboxSelected>>", lambda e: self.refresh())
        clear_btn = ttk.Button(search, text="×", style="Ghost.TButton", width=2, command=self.clear_search)
        clear_btn.pack(side="right", padx=(px(4), px(4)))
        wrap = tk.Frame(search, bg=SURFACE, width=px(248), height=px(32))
        wrap.pack(side="right")
        wrap.pack_propagate(False)
        self.search_entry = ttk.Entry(wrap, textvariable=self.keyword, font="Body")
        self.search_entry.place(x=0, y=0, relwidth=1.0, relheight=1.0)
        self.keyword.trace_add("write", lambda *_: self._schedule_refresh())
        with_placeholder(self.search_entry, "搜索姓名、学号…")

        self.content = tk.Frame(root, bg=CANVAS)
        self.content.pack(side="top", fill="both", expand=True)
        card = tk.Frame(self.content, bg=SURFACE, highlightbackground=BORDER, highlightthickness=1)
        card.pack(fill="both", expand=True, padx=px(16), pady=px(16))
        card.rowconfigure(0, weight=1)
        card.columnconfigure(0, weight=1)
        self.tree = ttk.Treeview(card, show="headings", selectmode="browse")
        vsb = ttk.Scrollbar(card, orient="vertical", command=self.tree.yview)
        hsb = ttk.Scrollbar(card, orient="horizontal", command=self.tree.xview)
        self.tree.configure(yscrollcommand=vsb.set, xscrollcommand=hsb.set)
        self.tree.grid(row=0, column=0, sticky="nsew")
        vsb.grid(row=0, column=1, sticky="ns")
        hsb.grid(row=1, column=0, sticky="ew")
        self.tree.bind("<Double-1>", lambda e: self.edit_selected())
        self.tree.bind("<Delete>", lambda e: self.delete_selected())
        self.tree.bind("<<TreeviewSelect>>", lambda e: self._update_actions())

        self.empty = EmptyState(card, on_add=self.add_record, on_import=self.import_data,
                                on_clear=self.clear_search)

        tk.Frame(root, bg=BORDER, height=1).pack(side="bottom", fill="x")
        status = tk.Frame(root, bg=SUBTLE, height=px(34))
        status.pack(side="bottom", fill="x")
        status.pack_propagate(False)
        left = tk.Frame(status, bg=SUBTLE)
        left.pack(side="left", fill="y", padx=(px(16), 0))
        tk.Label(left, text="数据目录", bg=SUBTLE, fg=TEXT_3, font="Micro").pack(side="left")
        self.path_label = tk.Label(left, textvariable=self.path_var, bg=SUBTLE, fg=TEXT_3,
                                   font="Mono")
        self.path_label.pack(side="left", padx=(px(8), 0))
        ttk.Button(left, text="打开文件夹", style="Link.TButton",
                   command=self.open_data_folder).pack(side="left", padx=(px(6), 0))
        right = tk.Frame(status, bg=SUBTLE)
        right.pack(side="right", fill="y", padx=(0, px(16)))
        self.flash_label = tk.Label(right, text="", bg=SUBTLE, fg=SUCCESS, font="Micro")
        self.count_label = tk.Label(right, text="", bg=SUBTLE, fg=TEXT_3, font="Micro")
        self.count_label.pack(side="right")
        self.flash_label.pack(side="right", padx=(0, px(10)))

        root.bind("<Control-n>", lambda e: self.add_record())
        root.bind("<Control-f>", lambda e: self.search_entry.focus_set())
        root.bind("<F5>", lambda e: self.refresh())
        self.root.protocol("WM_DELETE_WINDOW", self.on_close)
        self._update_actions()

    # ---- 刷新 ----
    def _schedule_refresh(self):
        if self._timer:
            self.root.after_cancel(self._timer)
        self._timer = self.root.after(150, self.refresh)

    def _display(self, text):
        text = "" if text is None else str(text)
        return text if len(text) <= 80 else text[:79] + "…"

    def switch_module(self, key):
        if key == self.store.active or self._busy:
            return
        self.store.active = key
        try:
            self.store.save()
        except OSError as e:
            self.flash("切换失败：%s" % e, "error")
            return
        self.keyword.set("")
        self.scope.set("全部字段")
        self.refresh()

    def on_table_changed(self, key, message=""):
        """新建 / 重命名 / 删除表之后刷新界面。"""
        if key in self.store.data["modules"]:
            self.store.active = key
            try:
                # 真正的数据改动上一步已经写过盘（并轮转过 .bak）；
                # 这里只补记「当前表」指针，不再轮转，避免把 .bak 冲成改动后的版本
                self.store.save(rotate=False)
            except OSError:
                pass
        self.keyword.set("")
        self.scope.set("全部字段")
        self._tab_sig = None
        self.refresh()
        if message:
            self.flash(message)

    def refresh(self):
        key = self.store.active
        sig = (key,) + tuple((k, self.store.label(k), self.store.count(k))
                             for k in self.store.module_order())
        if sig != self._tab_sig:
            self.tabbar.rebuild([(k, self.store.label(k), self.store.count(k))
                                 for k in self.store.module_order()], key)
            self._tab_sig = sig

        fields = self.store.mod_fields(key)
        labels = ["全部字段"] + [f["name"] for f in fields]
        self.scope_box.configure(values=labels)
        if self.scope.get() not in labels:
            self.scope.set("全部字段")
        scope_id = "all"
        if self.scope.get() != "全部字段":
            for f in fields:
                if f["name"] == self.scope.get():
                    scope_id = f["id"]
                    break

        cols = [f["id"] for f in fields]
        self.tree.configure(columns=cols)
        total_cols = len(fields)
        for i, f in enumerate(fields):
            width, anchor, stretch = column_layout(f, i, total_cols)
            self.tree.heading(f["id"], text=f["name"], anchor=anchor)
            self.tree.column(f["id"], width=px(width), minwidth=px(70), anchor=anchor, stretch=stretch)

        rows = self.store.filter(self.keyword.get(), scope_id, key)
        shown = rows[:DISPLAY_LIMIT]
        self._filtered = rows

        total = self.store.count(key)
        if total == 0:
            self.empty.show("empty", "还没有记录",
                            "点击「＋ 新增记录」逐条录入，或用「导入 Excel」批量导入。")
        elif not rows:
            self.empty.show("search", "没有符合条件的记录",
                            "当前搜索：「%s」　共 %d 条记录中匹配 0 条" % (self.keyword.get(), total))
        else:
            self.empty.hide()

        self._update_status(len(rows), total, len(shown))
        self._render_rows(shown, cols)
        self._update_actions()

    def _update_status(self, shown_rows, total, rendered):
        parts = ["共 %d 条记录" % total if shown_rows == total
                 else "筛选 %d 条 / 共 %d 条" % (shown_rows, total)]
        parts.append("已选 %d 条" % len(self.tree.selection()))
        text = " · ".join(parts)
        if rendered < shown_rows:
            text += "（列表只显示前 %d 条，导出不受影响）" % DISPLAY_LIMIT
        ok_dir = os.path.isdir(get_data_dir())
        if not ok_dir:
            text += " · 数据目录不可用"
        self.count_label.configure(text=text, fg=TEXT_3 if ok_dir else DANGER)

    def _update_actions(self):
        has = bool(self.tree.selection()) and not self._busy
        for btn in (self.edit_btn, self.del_btn):
            btn.state(["!disabled"] if has else ["disabled"])
        # 导出不依赖选中：没有选中时导出整表，所以只要不是忙就可用
        can_export = bool(self._filtered) and not self._busy
        self.export_btn.state(["!disabled"] if can_export else ["disabled"])
        self._update_status(len(self._filtered), self.store.count(self.store.active),
                            len(self.tree.get_children()))

    def _render_rows(self, rows, cols):
        """分批写入表格，避免几千行时界面卡住。"""
        self._render_token = getattr(self, "_render_token", 0) + 1
        token = self._render_token
        self.tree.delete(*self.tree.get_children())

        def step(start=0):
            if token != self._render_token:
                return
            end = min(start + 400, len(rows))
            for i in range(start, end):
                r = rows[i]
                self.tree.insert("", "end", iid=r["id"],
                                 values=[self._display(r["values"].get(fid, "")) for fid in cols])
            if end < len(rows):
                self.root.after(1, lambda: step(end))

        step()

    # ---- 记录操作 ----
    def selected_record(self):
        sel = self.tree.selection()
        if not sel:
            return None
        rid = sel[0]
        for r in self.store.mod_records():
            if r["id"] == rid:
                return r
        return None

    def add_record(self):
        if self._busy:
            return
        if not self.store.mod_fields():
            messagebox.showinfo("提示", "当前表还没有字段，请先在「字段管理」中添加。", parent=self.root)
            return
        RecordDialog(self)

    def edit_selected(self):
        rec = self.selected_record()
        if not rec or self._busy:
            return
        RecordDialog(self, rec)

    def delete_selected(self):
        rec = self.selected_record()
        if not rec or self._busy:
            return
        fields = self.store.mod_fields()
        preview = preview_text(self.store, rec, fields, 3)[:70]
        ok = ConfirmDialog.ask(self.root, "删除这条记录？",
                               "「%s」删除后无法恢复。" % (preview or "这条记录"),
                               ok_text="删除", danger=True, width=440)
        if not ok:
            return
        try:
            self.store.delete(rec["id"])
        except ValueError as e:
            messagebox.showerror("删除失败", str(e), parent=self.root)
            return
        except OSError as e:
            log_error("删除记录", str(e))
            messagebox.showerror("删除失败",
                                 "写入数据文件失败，原数据未改变：\n%s\n\n请检查磁盘空间或数据目录权限。"
                                 % e, parent=self.root)
            return
        self.flash("已删除 1 条记录")
        self.refresh()

    def manage_fields(self):
        if self._busy:
            return
        FieldsDialog(self)

    def new_table(self):
        if self._busy:
            return
        NewTableDialog(self)

    def manage_tables(self):
        if self._busy:
            return
        TableManageDialog(self)

    def clear_search(self):
        self.keyword.set("")
        self.scope.set("全部字段")
        self.refresh()
        self.search_entry.focus_set()

    def set_busy(self, flag):
        self._busy = flag
        state = ["disabled"] if flag else ["!disabled"]
        for btn in (self.add_btn, self.import_btn, self.template_btn):
            btn.state(state)
        self._update_actions()

    # ---- 导入 / 模板 / 导出 ----
    def download_template(self):
        if self._busy:
            return
        key = self.store.active
        stamp = datetime.now().strftime("%Y%m%d")
        name = "导入模板_%s_%s.xlsx" % (safe_filename(self.store.label(key)), stamp)
        path = filedialog.asksaveasfilename(
            parent=self.root, title="保存导入模板", defaultextension=".xlsx",
            initialfile=name, initialdir=get_data_dir(),
            filetypes=[("Excel 工作簿", "*.xlsx")])
        if not path:
            return
        try:
            build_template(path, self.store.mod_fields(key), self.store.label(key))
        except OSError as e:
            log_error("下载模板", "%s\n%s" % (path, e))
            messagebox.showerror("保存失败", "无法写入文件：\n%s" % e, parent=self.root)
            return
        self.flash("模板已保存：%s" % os.path.basename(path))
        messagebox.showinfo("模板已下载",
                            "模板已保存到：\n%s\n\n第 1 行为表头请勿改动，从第 2 行开始填写；"
                            "「填写说明」工作表列出了每个字段的填写要求。" % path, parent=self.root)

    def import_data(self):
        if self._busy:
            return
        key = self.store.active
        if not self.store.mod_fields(key):
            messagebox.showinfo("提示", "当前表还没有字段，请先在「字段管理」中添加。", parent=self.root)
            return
        path = filedialog.askopenfilename(
            parent=self.root, title="选择要导入的文件（%s）" % self.store.label(key),
            filetypes=[("Excel / CSV", "*.xlsx *.csv"), ("Excel 工作簿", "*.xlsx"),
                       ("CSV 文件", "*.csv"), ("所有文件", "*.*")])
        if not path:
            return
        ImportDialog(self, path, key)

    def export_menu(self):
        if self._busy:
            return
        if not (self._filtered or []):
            self.flash("当前表没有可导出的记录", "error")
            return
        ExportDialog(self)

    def export(self, fmt, rows=None):
        rows = list(self._filtered if rows is None else rows)
        if not rows:
            self.flash("当前没有可导出的记录", "error")
            return
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        default = "%s_%s.%s" % (safe_filename(self.store.label(self.store.active)), stamp, fmt)
        path = filedialog.asksaveasfilename(
            parent=self.root, title="导出为 " + fmt.upper(), defaultextension="." + fmt,
            initialfile=default, initialdir=get_data_dir(),
            filetypes=[("Excel 工作簿", "*.xlsx")] if fmt == "xlsx" else [("CSV 文件", "*.csv")])
        if not path:
            return
        try:
            if fmt == "xlsx":
                export_xlsx(path, self.store.mod_fields(), rows)
            else:
                export_csv(path, self.store.mod_fields(), rows)
        except OSError as e:
            log_error("导出 %s" % fmt, "%s\n%s" % (path, e))
            messagebox.showerror("导出失败", "无法写入文件：\n%s" % e, parent=self.root)
            return
        self.flash("已导出 %d 条记录" % len(rows))

    def open_settings(self):
        if self._busy:
            return
        SettingsDialog(self)

    def open_data_folder(self):
        path = get_data_dir()
        if not os.path.isdir(path):
            messagebox.showwarning(
                "数据目录不可用",
                "当前数据目录不存在或已断开（可能是移动硬盘未连接）：\n%s\n\n"
                "可重新连接后重试，或在「设置」中改回其他目录。" % path, parent=self.root)
            return
        try:
            if sys.platform.startswith("win"):
                os.startfile(path)  # noqa
            elif sys.platform == "darwin":
                subprocess.Popen(["open", path])
            else:
                subprocess.Popen(["xdg-open", path])
        except Exception:
            messagebox.showinfo("数据位置", "数据文件夹：\n%s" % path, parent=self.root)

    # ---- 数据目录 ----
    def _update_path_label(self):
        path = get_data_dir()
        if len(path) > 58:
            path = path[:22] + "…" + path[-32:]
        self.path_var.set(path)
        if self.path_label is not None:
            self.path_label.configure(fg=TEXT_3 if dir_available(get_data_dir()) else DANGER)

    def after_dir_change(self):
        self._update_path_label()
        self.refresh()
        self.flash("数据目录已切换")

    # ---- 提示 ----
    def flash(self, text, kind="success"):
        if self._flash_timer:
            try:
                self.root.after_cancel(self._flash_timer)
            except Exception:
                pass
        if kind == "error":
            self.flash_label.configure(text=text, fg=DANGER)
        elif kind == "warn":
            self.flash_label.configure(text=text, fg=WARNING)
        else:
            stamp = datetime.now().strftime("%H:%M")
            self.flash_label.configure(text="● %s %s" % (text, stamp), fg=SUCCESS)
        self._flash_timer = self.root.after(4000, self._clear_flash)

    def _clear_flash(self):
        self.flash_label.configure(text="")
        self._flash_timer = None

    def on_close(self):
        dlg = self._import_dialog
        if dlg is not None and not dlg._closed and dlg.phase in ("read", "scan", "apply"):
            ok = ConfirmDialog.ask(
                self.root, "导入尚未完成，确定退出？",
                "现在退出会中断导入：已写入的记录会保留，未处理的行不会写入。",
                ok_text="退出", danger=True)
            if not ok:
                return
            dlg.cancel_ev.set()
            worker = getattr(dlg, "_apply_thread", None)
            if worker is not None:
                worker.join(timeout=2.0)
        self.root.destroy()


# --------------------------------------------------------------------------
# 启动
# --------------------------------------------------------------------------
def enable_dpi_awareness():
    if not sys.platform.startswith("win"):
        return
    try:
        import ctypes
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        try:
            import ctypes
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def acquire_single_instance():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind(("127.0.0.1", SINGLE_INSTANCE_PORT))
        s.listen(1)
        return s
    except OSError:
        s.close()
        return None


def resolve_startup_dir():
    """按设置决定数据目录；不可用时退回默认目录并给出提示。"""
    if os.environ.get("INFOENTRY_DATA_DIR"):
        set_data_dir(os.environ["INFOENTRY_DATA_DIR"])
        return ""

    configured = (load_settings().get("dataDir") or "").strip()
    default = default_data_dir()
    set_data_dir(default)
    if not configured or same_path(configured, default):
        return ""
    if dir_available(configured):
        set_data_dir(configured)
        return ""
    return ("设置的数据目录当前不可用（可能移动硬盘未连接、目录被删除或无写入权限）：\n%s\n\n"
            "本次将使用默认目录：\n%s\n\n目录设置已保留，问题解决后重新启动即可自动回到原目录。"
            % (configured, default))


def main():
    enable_dpi_awareness()
    lock = acquire_single_instance()
    if lock is None:
        root = tk.Tk()
        root.withdraw()
        messagebox.showinfo(APP_NAME, "程序已经在运行中，请查看任务栏中已打开的窗口。")
        root.destroy()
        return

    notice = resolve_startup_dir()
    data_path = os.path.join(get_data_dir(), "data.json")
    try:
        store = Store(data_path)
    except OSError as e:
        default_path = os.path.join(default_data_dir(), "data.json")
        try:
            set_data_dir(default_data_dir())
            store = Store(default_path)
            notice = ("原数据目录无法读取：\n%s\n\n%s\n\n本次已退回默认目录：\n%s"
                      % (data_path, e, default_data_dir()))
            data_path = default_path
        except OSError as e2:
            root = tk.Tk()
            root.withdraw()
            messagebox.showerror(APP_NAME, "无法读写数据文件：\n%s\n\n%s\n\n默认目录也不可用：\n%s"
                                 % (data_path, e, e2))
            root.destroy()
            return

    root = tk.Tk()
    App(root, store, notice=notice)
    root.mainloop()


if __name__ == "__main__":
    def _thread_hook(args):
        if args.exc_type is SystemExit:
            return
        log_error("后台线程", "".join(traceback.format_exception(args.exc_type, args.exc_value,
                                                                args.exc_traceback)))

    threading.excepthook = _thread_hook
    try:
        main()
    except Exception:
        detail = traceback.format_exc()
        log_error("程序启动", detail)
        try:
            r = tk.Tk()
            r.withdraw()
            messagebox.showerror(APP_NAME,
                                 "程序启动失败，可能是数据文件或数据目录有问题。\n\n"
                                 "已把详细信息写入数据目录的 error.log。\n"
                                 "如仍无法启动，可先把数据目录改名为 InfoEntry.bak 再试一次。")
            r.destroy()
        except Exception:
            pass
        sys.exit(1)
