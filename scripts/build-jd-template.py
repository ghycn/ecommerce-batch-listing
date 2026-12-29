#!/usr/bin/env python3
"""生成京东（京麦）版商品资料模板与填写示例。

京东（京麦）发品表单使用统一的「京东价（元）」，支持 1:1 主图（最多 10 张）、
详情图（最多 50 张）、可选白底图，以及「包装清单 / 商品毛重 / 发货时效 / 上架方式」等字段。

用法：
    python3 scripts/build-jd-template.py

产物：
    resources/templates/京东商品资料模板.xlsx   （空白）
    resources/templates/京东商品资料示例.xlsx   （填好并内嵌图片）
"""
import os
from io import BytesIO

from PIL import Image, ImageDraw
from openpyxl import Workbook
from openpyxl.drawing.image import Image as XLImage
from openpyxl.styles import Font, PatternFill
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEMPLATES = os.path.join(ROOT, "resources", "templates")

HEADER_FILL = PatternFill("solid", fgColor="FFF2CC")  # 黄色 = 必须填写
OPTIONAL_FILL = PatternFill("solid", fgColor="F2F4F8")  # 浅灰 = 选填/按类目
TITLE_FONT = Font(bold=True, size=12)
HEADER_FONT = Font(bold=True)
NOTE_FONT = Font(size=9, color="808080")

INFO_ROWS = [
    ("模板版本", "5", "无需填写", "固定为 5（京东版），无需修改"),
    ("商品编码", "", "软件必填", "用于软件识别，同时作为京麦后台的「商品货号」。同一商品保持同一编码"),
    ("商家编码", "", "选填", "京麦商品级外部商家编码；留空时沿用商品编码"),
    ("商品标题", "", "必填", "最多 60 字符（汉字按 2 字符计算），不含违禁极限词"),
    (
        "目标类目",
        "",
        "必填",
        "填写京麦后台完整类目路径，用 > 分隔，最后一级须与京麦可选叶子类目一致",
    ),
    (
        "商品品牌",
        "",
        "选店后确认",
        "填写该京东店铺已授权的品牌名；无品牌类目可留空或按后台要求填写",
    ),
    ("材质", "", "按类目", "按后台该类目实际选项填写；后台没有该属性可留空"),
    ("适用人群", "", "按类目", "按后台选项填写，如 成人 / 儿童 / 通用"),
    ("是否可折叠", "", "按类目", "可折叠 / 不可折叠 / 半折叠"),
    ("包装清单", "商品本体×1", "选填", "京麦商品发布页常用项，留空时默认填写「商品本体×1」"),
    ("商品毛重（kg）", "", "选填", "正数，最多三位小数，如 0.85；部分类目在京麦后台必填"),
    ("运费模板", "", "选填", "填写京麦店铺中的运费模板名称；留空则沿用店铺默认运费设置"),
    ("发货时效", "48小时", "选填", "24小时 / 48小时 / 72小时"),
    ("发货地省份", "", "选填", "如「广东」，按类目需要选填"),
    ("发货地城市", "", "选填", "如「深圳」，按类目需要选填"),
    ("上架方式", "放入待售", "必填", "放入待售（提交暂不上架）/ 保存草稿，正式上架请在京麦操作"),
    ("参考价（元）", "", "选填", "可选市场价/划线价，须高于京东价"),
    ("7天无理由退货", "按平台规则", "选填", "是 / 否 / 按平台规则"),
    ("正品发票", "是", "选填", "是 / 否 / 按平台规则"),
    ("是否测试素材", "否", "选填", "是 / 否。填「是」时仅作流程验证"),
]

SKU_HEADER = [
    "规格编码",
    "规格一名称",
    "规格一值",
    "规格二名称",
    "规格二值",
    "京东价（元）",
    "库存",
    "规格图",
]

IMAGE_ROWS = (
    [("1:1主图", i + 1, "必填，1:1，推荐 800x800 以上且小于 3MB，最多 10 张；第一张为主图") for i in range(10)]
    + [("白底图", 1, "选填，800x800 纯白底（京麦透明图/白底图位）")]
    + [("详情图", i + 1, "选填，最多 50 张；支持长图，宽度建议 750px–990px") for i in range(50)]
)

EXAMPLE = {
    "商品编码": "JD-DEMO-01",
    "商家编码": "JD-OUTER-01",
    "商品标题": "京东演示配色卡套装 便携收纳家用教学款",
    "目标类目": "演示类目 > 教学用品 > 色卡",
    "商品品牌": "示例品牌",
    "材质": "纸",
    "适用人群": "成人",
    "是否可折叠": "不可折叠",
    "包装清单": "配色卡×1、收纳盒×1",
    "商品毛重（kg）": "0.35",
    "运费模板": "全国包邮模板",
    "发货时效": "48小时",
    "发货地省份": "广东",
    "发货地城市": "深圳",
    "上架方式": "放入待售",
    "参考价（元）": "29.90",
    "7天无理由退货": "是",
    "正品发票": "是",
    "是否测试素材": "否",
}

EXAMPLE_SKUS = [
    ("JD-DEMO-01-STD", "款式", "标准版", "", "", "19.90", "50", ""),
    ("JD-DEMO-01-PRO", "款式", "升级版", "", "", "25.90", "30", ""),
]
EXAMPLE_ATTRS = [("风格", "简约", "否"), ("适用场景", "教学演示", "否")]


def color_card(index):
    background = (180 - index * 5, 42 + index * 6, 52 + index * 4)
    canvas = Image.new("RGB", (800, 800), background)
    draw = ImageDraw.Draw(canvas)
    draw.rectangle((100, 120, 700, 680), outline="white", width=12)
    draw.ellipse((220, 220, 580, 580), fill=(248, 240, 220))
    output = BytesIO()
    canvas.save(output, format="PNG")
    output.seek(0)
    return output


def build(path, with_example=False):
    wb = Workbook()

    info = wb.active
    info.title = "商品资料"
    info["A1"] = "京东（京麦）商品资料"
    info["A1"].font = TITLE_FONT
    info["A2"] = "一份 Excel 对应一件商品，可填写多个 SKU。标黄列需要填写；图片直接插在「图片清单」页。"
    info["A2"].font = NOTE_FONT
    for index, label in enumerate(["项目", "填写值", "填写要求", "填写说明"], start=1):
        cell = info.cell(row=4, column=index, value=label)
        cell.font = HEADER_FONT

    row = 5
    for name, default_val, requirement, note in INFO_ROWS:
        if name == "模板版本":
            value = "5"
        elif with_example:
            value = EXAMPLE.get(name, default_val)
        else:
            value = default_val if name in ("包装清单", "发货时效", "上架方式") else ""
        info.cell(row=row, column=1, value=name)
        cell = info.cell(row=row, column=2, value=value)
        cell.fill = HEADER_FILL if requirement in ("必填", "软件必填") else OPTIONAL_FILL
        info.cell(row=row, column=3, value=requirement)
        info.cell(row=row, column=4, value=note)
        row += 1

    row += 1
    info.cell(row=row, column=1, value="其他类目属性：只填写该类目实际需要的属性，不重复填写上方已有属性。")
    info.cell(row=row, column=1).font = NOTE_FONT
    row += 1
    for index, label in enumerate(["属性名称", "填写值", "后台必填"], start=1):
        info.cell(row=row, column=index, value=label).font = HEADER_FONT
    row += 1
    attrs = EXAMPLE_ATTRS if with_example else [("", "", ""), ("", "", "")]
    for name, value, required in attrs:
        info.cell(row=row, column=1, value=name)
        info.cell(row=row, column=2, value=value).fill = HEADER_FILL
        info.cell(row=row, column=3, value=required)
        row += 1

    dropdowns = {
        "发货时效": "24小时,48小时,72小时",
        "上架方式": "放入待售,保存草稿",
        "7天无理由退货": "是,否,按平台规则",
        "正品发票": "是,否,按平台规则",
        "是否可折叠": "可折叠,不可折叠,半折叠",
        "是否测试素材": "是,否",
    }
    for name, options in dropdowns.items():
        row_idx = next((i for i, r in enumerate(INFO_ROWS, start=5) if r[0] == name), None)
        if row_idx is None:
            continue
        rule = DataValidation(type="list", formula1=f'"{options}"', allow_blank=True, showDropDown=False)
        info.add_data_validation(rule)
        rule.add(info.cell(row=row_idx, column=2))

    for column, width in zip("ABCD", (16, 46, 14, 64)):
        info.column_dimensions[column].width = width

    sku = wb.create_sheet("规格清单")
    sku["A1"] = "商品规格清单"
    sku["A1"].font = TITLE_FONT
    sku["A2"] = (
        "一行一个 SKU。京东价与库存必填；单规格商品可留空规格名称和值。"
        "规格编码与规格图均为选填，每行可在「规格图」格插入一张图片。"
    )
    sku["A2"].font = NOTE_FONT
    for index, label in enumerate(SKU_HEADER, start=1):
        cell = sku.cell(row=4, column=index, value=label)
        cell.font = HEADER_FONT
    rows = EXAMPLE_SKUS if with_example else [("", "", "", "", "", "", "", "")]
    for offset, values in enumerate(rows):
        for index, value in enumerate(values, start=1):
            sku.cell(row=5 + offset, column=index, value=value).fill = HEADER_FILL
    for column, width in zip("ABCDEFGH", (18, 12, 14, 12, 14, 14, 10, 16)):
        sku.column_dimensions[column].width = width

    pictures = wb.create_sheet("图片清单")
    pictures["A1"] = "商品图片清单"
    pictures["A1"].font = TITLE_FONT
    pictures["A2"] = (
        "每行在「图片」格插入一张图片，左上角放在对应格内，保存为 .xlsx。"
        "不要填文件名，也不要用网络图片链接。"
    )
    pictures["A2"].font = NOTE_FONT
    for index, label in enumerate(["用途", "顺序", "图片", "填写要求"], start=1):
        pictures.cell(row=4, column=index, value=label).font = HEADER_FONT
    for offset, (kind, order, note) in enumerate(IMAGE_ROWS):
        r = 5 + offset
        pictures.cell(row=r, column=1, value=kind)
        pictures.cell(row=r, column=2, value=order)
        pictures.cell(row=r, column=4, value=note)
        pictures.cell(row=r, column=3).fill = HEADER_FILL
        pictures.row_dimensions[r].height = 96
    for column, width in zip("ABCD", (14, 8, 22, 66)):
        pictures.column_dimensions[column].width = width

    if with_example:
        for offset, (kind, order, _) in enumerate(IMAGE_ROWS):
            if (kind == "1:1主图" and order <= 3) or (kind == "详情图" and order <= 2):
                idx = order if kind == "1:1主图" else 10 + order
                picture = XLImage(color_card(idx))
                picture.width, picture.height = 120, 120
                pictures.add_image(picture, f"C{5 + offset}")

    for sheet in wb.worksheets:
        sheet.freeze_panes = "A5"

    wb.save(path)
    print(f"已生成 {os.path.relpath(path, ROOT)}")


def main():
    os.makedirs(TEMPLATES, exist_ok=True)
    blank = os.path.join(TEMPLATES, "京东商品资料模板.xlsx")
    example = os.path.join(TEMPLATES, "京东商品资料示例.xlsx")
    build(blank)
    build(example, with_example=True)


if __name__ == "__main__":
    main()
