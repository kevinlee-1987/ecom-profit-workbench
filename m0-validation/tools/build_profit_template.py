"""生成 M0 利润验证模板（m0-validation/profit-template.xlsx）。

口径与 specs/005-profit-engine 一致（spec FR-001~FR-017、data-model F、research R8）。
Excel 做不到或 M0 不需要的地方做了简化，写在「说明」工作表中。
运行：python m0-validation/tools/build_profit_template.py
"""
from pathlib import Path

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

OUT = Path(__file__).resolve().parents[1] / 'profit-template.xlsx'

FONT = 'Arial'
F_TITLE = Font(name=FONT, size=14, bold=True)
F_HEAD = Font(name=FONT, size=10, bold=True, color='FFFFFF')
F_INPUT = Font(name=FONT, size=10, color='0000FF')
F_CALC = Font(name=FONT, size=10, color='000000')
F_NOTE = Font(name=FONT, size=9, italic=True, color='666666')
F_BODY = Font(name=FONT, size=10)
FILL_HEAD_IN = PatternFill('solid', fgColor='1F4E78')
FILL_HEAD_CALC = PatternFill('solid', fgColor='595959')
FILL_INPUT = PatternFill('solid', fgColor='FFF2CC')
THIN = Side(style='thin', color='D9D9D9')
BORDER = Border(bottom=THIN)

MONEY = '#,##0.00;(#,##0.00);-'
PCT = '0.0%;(0.0%);-'
RATE = '0.00%'
ROI = '0.00'
DATE = 'yyyy-mm-dd'
TEXT = '@'

HEAD_ROW = 4
FIRST = 5
N_ORDERS = 2000
N_PROMO = 2000
N_BILL = 3000
N_COST = 1000
N_LIST = 300

LAST_ORDER = FIRST + N_ORDERS - 1
LAST_PROMO = FIRST + N_PROMO - 1
LAST_BILL = FIRST + N_BILL - 1
LAST_COST = FIRST + N_COST - 1
LAST_LIST = FIRST + N_LIST - 1

REFUND_TYPES = ['无', '发货前退款', '仅退款', '退货退款', '部分退款']

wb = Workbook()


def sheet(title, subtitle):
    ws = wb.create_sheet(title)
    ws['A1'] = title
    ws['A1'].font = F_TITLE
    ws['A2'] = subtitle
    ws['A2'].font = F_NOTE
    ws.sheet_view.showGridLines = False
    return ws


def header(ws, cols):
    """cols: [(标题, 宽度, 'in'|'calc', 注释或 None)]"""
    for i, (name, width, kind, note) in enumerate(cols, start=1):
        c = ws.cell(row=HEAD_ROW, column=i, value=name)
        c.font = F_HEAD
        c.fill = FILL_HEAD_IN if kind == 'in' else FILL_HEAD_CALC
        c.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        if note:
            c.comment = Comment(note, 'pdd-profit')
        ws.column_dimensions[get_column_letter(i)].width = width
    ws.row_dimensions[HEAD_ROW].height = 32
    ws.freeze_panes = ws.cell(row=FIRST, column=2)


def input_block(ws, col_idx, first, last, fmt=None):
    for r in range(first, last + 1):
        c = ws.cell(row=r, column=col_idx)
        c.font = F_INPUT
        c.fill = FILL_INPUT
        if fmt:
            c.number_format = fmt


def formula_block(ws, col_idx, first, last, tpl, fmt=None):
    for r in range(first, last + 1):
        c = ws.cell(row=r, column=col_idx, value=tpl.format(r=r))
        c.font = F_CALC
        if fmt:
            c.number_format = fmt


def list_validation(ws, values, rng):
    dv = DataValidation(type='list', formula1='"' + ','.join(values) + '"', allow_blank=True)
    dv.error = '请从下拉列表中选择'
    ws.add_data_validation(dv)
    dv.add(rng)


# ======================================================================
# 说明
# ======================================================================
ws = wb.active
ws.title = '说明'
ws.sheet_view.showGridLines = False
ws.column_dimensions['A'].width = 3
ws.column_dimensions['B'].width = 110
lines = [
    ('pdd-profit M0 利润验证模板', F_TITLE),
    ('用途：用卖家的真实（脱敏）报表手工算出利润和保本 ROI，请卖家核对（M0 判断点 A2、A3，见 m0-validation/checklist.md）。', F_BODY),
    ('口径与利润引擎 specs/005-profit-engine 完全一致；卖家认可的结果会整理成 expected.json，作为代码的金样本测试。', F_BODY),
    ('', F_BODY),
    ('怎么填', Font(name=FONT, size=11, bold=True)),
    ('1. 「参数」页：确认费率、面单、包材等。标注「M0 校准」的要用真实账单核对。', F_BODY),
    ('2. 「成本表」页：填写每个商家编码、SKU ID 或商品 ID 的单件成本和生效日期。', F_BODY),
    ('3. 「订单」「推广」「账单」三页：从报表中粘贴对应的列（只粘贴黄色格）。订单号、SKU ID、商家编码请以文本粘贴，避免长数字丢失精度。', F_BODY),
    ('4. 「保本ROI」「计划盈亏」两页：在第一列列出要看的商品 ID 和推广计划 ID。', F_BODY),
    ('5. 「汇总」页：填入卖家自己算的月利润，查看差异是否在 1% 以内。', F_BODY),
    ('6. 各页第 5–10 行左右是虚构的示例数据，粘贴真实数据前请先删除（只删黄色格里的内容，灰色表头的列不要动）。', F_BODY),
    ('', F_BODY),
    ('颜色约定', Font(name=FONT, size=11, bold=True)),
    ('黄色底、蓝色字：需要填写的输入；灰色表头的列：公式，不要修改。表头带红色小三角的，鼠标悬停可以看说明。', F_BODY),
    ('每页预留的行数：订单 2000 行，推广 2000 行，账单 3000 行，成本 1000 行。不够时，把最后一行公式向下复制。', F_BODY),
    ('', F_BODY),
    ('口径（对应 005）', Font(name=FONT, size=11, bold=True)),
    ('· 成本匹配（FR-002）：按 商家编码 > SKU ID > 商品 ID 的顺序，取下单日及以前最近生效的那条成本；都匹配不到时标记「成本缺失」，不计入利润合计（FR-003）。', F_BODY),
    ('· 预估利润（FR-001）= 有效收入 − 商品成本 − 技术服务费 − 类目扣点 − 运费险 − 面单 − 包材赠品 − 推广分摊 − 预估售后损耗。', F_BODY),
    ('· 推广分摊（FR-007）：商品当日推广花费 × 本单收入 ÷ 商品当日全部订单收入；商品当日没有订单的花费计入「未分摊推广费」。', F_BODY),
    ('· 退款冲回（FR-017）：发货前退款冲回收入、成本、面单、包材；仅退款只冲回收入；退货退款冲回收入，并按可回收比例冲回成本（货已退回时）；部分退款只冲回退款金额。推广费都不冲回。', F_BODY),
    ('· 预估售后损耗（data-model F）：只对没有退款的订单计提 = 退款率 × (收入 − 可退还的平台费)；商品订单数 ≥ 30 时用商品退款率，否则用店铺退款率（FR-006）。', F_BODY),
    ('· 保本 ROI（FR-009、research R8）：商品推广前利润率 = Σ推广前利润 ÷ Σ有效收入（只统计有成本的订单）；保本 ROI = 1 ÷ 利润率。', F_BODY),
    ('· 计划保本 ROI（FR-013）= Σ推广成交额 ÷ Σ(推广成交额 × 商品利润率)；估算亏损 = 花费 − Σ(推广成交额 × 利润率)；与保本 ROI 相差 10% 以内为「接近保本」（FR-011）。', F_BODY),
    ('· 实际利润（FR-014、research R11）= 平台结算净额（该订单账单流水之和）− 商品成本 − 面单 − 包材赠品 − 推广分摊。', F_BODY),
    ('', F_BODY),
    ('与 005 的差异（Excel 简化，M0 可以接受）', Font(name=FONT, size=11, bold=True)),
    ('· 退款率和保本 ROI 的统计期，是表内的全部订单（通常是一个月）；005 用的是近 30 天和 1/7/14/30 天窗口。', F_BODY),
    ('· 推广分摊没有用最大余数法取整，误差在 0.01 元以内。', F_BODY),
    ('· 每个工作簿只对应一个店铺，不区分「共用成本」和「店铺成本」；一个商品没有被列进「保本ROI」页时，它所在的计划判定为「未知」。', F_BODY),
    ('· 退款时平台费是否退还，用「参数」页的开关统一设置（M0 校准项 C5），005 以账单实际返还为准。', F_BODY),
    ('', F_BODY),
    ('数据安全', Font(name=FONT, size=11, bold=True)),
    ('只粘贴脱敏后的数据：不要粘贴买家姓名、电话、地址列。填好的模板放在 m0-validation/samples/<卖家代号>/ 下，这个目录不进 git。', F_BODY),
]
for i, (text, font) in enumerate(lines, start=1):
    c = ws.cell(row=i, column=2, value=text)
    c.font = font
    c.alignment = Alignment(wrap_text=True, vertical='top')

# ======================================================================
# 参数
# ======================================================================
ws = sheet('参数', '黄色格可以修改；标注「M0 校准」的，要用真实账单核对后再改。')
ws.column_dimensions['A'].width = 3
ws.column_dimensions['B'].width = 30
ws.column_dimensions['C'].width = 14
ws.column_dimensions['D'].width = 70
params = [
    # (行, 名称, 值, 格式, 说明, 是否输入)
    (5, '技术服务费率', 0.006, RATE, 'M0 校准 C1：默认假设为成交额的 0.6%（005 research R9）', True),
    (6, '类目扣点率', 0, RATE, 'M0 校准 C2：默认 0', True),
    (7, '运费险（元/单）', 0, MONEY, 'M0 校准 C3：卖家承担时填写每单金额', True),
    (8, '快递面单（元/单）', 2.8, MONEY, '店铺默认值（004 FR-016）；每单一票', True),
    (9, '包材与赠品（元/件）', 0.5, MONEY, '店铺默认值；按件计算', True),
    (10, '退货可回收比例', 1, PCT, '退货退款且货已退回时，冲回的商品成本比例，默认 100%', True),
    (11, '退款时平台费是否退还', '是', None, 'M0 校准 C5：「是」表示技术服务费和扣点按退款后的有效收入计算', True),
    (12, '商品退款率的最少订单数', 30, '0', '商品订单数达到这个数时用商品退款率，否则用店铺退款率（FR-006）', True),
    (14, '店铺退款率（自动计算）', f'=IF(COUNTIF(订单!$A${FIRST}:$A${LAST_ORDER},"<>")=0,0,SUMPRODUCT(COUNTIFS(订单!$A${FIRST}:$A${LAST_ORDER},"<>",订单!$H${FIRST}:$H${LAST_ORDER},{{"发货前退款","仅退款","退货退款","部分退款"}}))/COUNTIF(订单!$A${FIRST}:$A${LAST_ORDER},"<>"))',
     PCT, '有退款的订单数 ÷ 全部订单数', False),
]
ws.cell(row=4, column=2, value='参数').font = Font(name=FONT, bold=True)
ws.cell(row=4, column=3, value='值').font = Font(name=FONT, bold=True)
ws.cell(row=4, column=4, value='说明').font = Font(name=FONT, bold=True)
for r, name, val, fmt, note, is_input in params:
    ws.cell(row=r, column=2, value=name).font = F_BODY
    c = ws.cell(row=r, column=3, value=val)
    c.font = F_INPUT if is_input else F_CALC
    if is_input:
        c.fill = FILL_INPUT
    if fmt:
        c.number_format = fmt
    ws.cell(row=r, column=4, value=note).font = F_NOTE
list_validation(ws, ['是', '否'], 'C11')

P_TECH, P_COMM, P_INS, P_WAYBILL, P_PACK, P_RECOVER, P_FEE_REFUND, P_MIN_SAMPLE, P_STORE_RATE = (
    '参数!$C$5', '参数!$C$6', '参数!$C$7', '参数!$C$8', '参数!$C$9', '参数!$C$10', '参数!$C$11', '参数!$C$12', '参数!$C$14')

# ======================================================================
# 成本表
# ======================================================================
ws = sheet('成本表', '一行一条成本：同一个键、同一个生效日期只能有一行（004 FR-002）。价格变了就新增一行，填新的生效日期。')
header(ws, [
    ('键类型', 12, 'in', '商家编码 / SKU ID / 商品ID'),
    ('键值', 22, 'in', '以文本粘贴'),
    ('单件成本（元）', 14, 'in', None),
    ('生效日期', 13, 'in', '从这天 0 点起生效；想让它适用全部历史订单，就填一个足够早的日期，比如 2000-01-01'),
    ('备注', 30, 'in', None),
])
for col, fmt in [(1, None), (2, TEXT), (3, MONEY), (4, DATE), (5, None)]:
    input_block(ws, col, FIRST, LAST_COST, fmt)
list_validation(ws, ['商家编码', 'SKU ID', '商品ID'], f'A{FIRST}:A{LAST_COST}')
cost_examples = [
    ('商家编码', 'MC-001', 20, '2026-01-01', '示例：按商家编码'),
    ('商家编码', 'MC-001', 22, '2026-09-10', '示例：9 月 10 日起调价'),
    ('SKU ID', 'SKU-B1', 15, '2026-01-01', '示例：按 SKU'),
    ('商品ID', 'G-300', 8, '2026-01-01', '示例：商品级成本，所有规格共用'),
]

# ======================================================================
# 订单
# ======================================================================
ws = sheet('订单', '一行一笔订单（一单多 SKU 时一行一个 SKU）。黄色列从订单报表粘贴，灰色列自动计算。')
C = {}  # 列名 → 列字母
order_cols = [
    ('A', '订单号', 22, 'in', None),
    ('B', '下单日期', 12, 'in', '只填日期，不要带时间'),
    ('C', '商品ID', 14, 'in', None),
    ('D', 'SKU ID', 16, 'in', None),
    ('E', '商家编码', 14, 'in', None),
    ('F', '数量', 7, 'in', None),
    ('G', '卖家实际收入', 13, 'in', 'M0 校准 C4：已扣商家承担的优惠，含平台补贴（005 data-model A1 中的 sellerIncome）'),
    ('H', '退款类型', 11, 'in', '只填已完成的退款：无 / 发货前退款 / 仅退款 / 退货退款 / 部分退款'),
    ('I', '退款金额', 11, 'in', '部分退款时填写'),
    ('J', '货已退回', 9, 'in', '退货退款时填 是 / 否'),
    ('K', '成本·商家编码', 11, 'calc', '辅助列：按商家编码匹配到的成本'),
    ('L', '成本·SKU', 11, 'calc', '辅助列'),
    ('M', '成本·商品', 11, 'calc', '辅助列'),
    ('N', '单件成本', 11, 'calc', '商家编码 > SKU ID > 商品 ID（FR-002）'),
    ('O', '成本来源', 10, 'calc', None),
    ('P', '成本缺失', 8, 'calc', '为「是」时不计入利润合计（FR-003）'),
    ('Q', '商品成本', 11, 'calc', '已按退款类型冲回（FR-017）'),
    ('R', '有效收入', 11, 'calc', '退款冲回后的收入'),
    ('S', '技术服务费', 11, 'calc', None),
    ('T', '类目扣点', 10, 'calc', None),
    ('U', '运费险', 9, 'calc', None),
    ('V', '面单', 9, 'calc', '发货前退款时冲回'),
    ('W', '包材赠品', 10, 'calc', '发货前退款时冲回'),
    ('X', '推广分摊', 10, 'calc', '商品当日推广花费 × 本单收入 ÷ 商品当日收入（FR-007）'),
    ('Y', '退款率', 9, 'calc', 'FR-006'),
    ('Z', '预估售后损耗', 11, 'calc', '只对没有退款的订单计提'),
    ('AA', '预估利润', 12, 'calc', 'FR-001'),
    ('AB', '推广前利润', 12, 'calc', '预估利润 + 推广分摊，用于保本 ROI'),
    ('AC', '平台结算净额', 12, 'calc', '该订单在「账单」页的流水之和；没有流水时为空'),
    ('AD', '实际利润', 12, 'calc', '平台结算净额 − 商品成本 − 面单 − 包材 − 推广分摊'),
    ('AE', '实际 − 预估', 11, 'calc', '差异大的订单，说明预估口径有偏差'),
]
header(ws, [(n, w, k, note) for _, n, w, k, note in order_cols])
for col, name, *_ in order_cols:
    C[name] = col

in_fmts = {'A': TEXT, 'B': DATE, 'C': TEXT, 'D': TEXT, 'E': TEXT, 'F': '0', 'G': MONEY, 'H': None, 'I': MONEY, 'J': None}
for col, fmt in in_fmts.items():
    input_block(ws, ord(col) - 64, FIRST, LAST_ORDER, fmt)
list_validation(ws, REFUND_TYPES, f'H{FIRST}:H{LAST_ORDER}')
list_validation(ws, ['是', '否'], f'J{FIRST}:J{LAST_ORDER}')

CT = '成本表'


def cost_lookup(keytype, keycell):
    mx = (f'_xlfn.MAXIFS({CT}!$D${FIRST}:$D${LAST_COST},{CT}!$A${FIRST}:$A${LAST_COST},"{keytype}",'
          f'{CT}!$B${FIRST}:$B${LAST_COST},{keycell},{CT}!$D${FIRST}:$D${LAST_COST},"<="&$B{{r}})')
    return (f'=IF(OR($A{{r}}="",{keycell}=""),"",IF({mx}=0,"",SUMIFS({CT}!$C${FIRST}:$C${LAST_COST},'
            f'{CT}!$A${FIRST}:$A${LAST_COST},"{keytype}",{CT}!$B${FIRST}:$B${LAST_COST},{keycell},'
            f'{CT}!$D${FIRST}:$D${LAST_COST},{mx})))')


fee_base = f'IF({P_FEE_REFUND}="是",$R{{r}},$G{{r}})'
refund_count_prod = (f'SUMPRODUCT(COUNTIFS($C${FIRST}:$C${LAST_ORDER},$C{{r}},$H${FIRST}:$H${LAST_ORDER},'
                     '{{"发货前退款","仅退款","退货退款","部分退款"}}))')
n_prod = f'COUNTIF($C${FIRST}:$C${LAST_ORDER},$C{{r}})'
day_spend = f'SUMIFS(推广!$F${FIRST}:$F${LAST_PROMO},推广!$D${FIRST}:$D${LAST_PROMO},$C{{r}},推广!$E${FIRST}:$E${LAST_PROMO},$B{{r}})'
day_income = f'SUMIFS($G${FIRST}:$G${LAST_ORDER},$C${FIRST}:$C${LAST_ORDER},$C{{r}},$B${FIRST}:$B${LAST_ORDER},$B{{r}})'
has_refund = 'OR($H{r}="发货前退款",$H{r}="仅退款",$H{r}="退货退款",$H{r}="部分退款")'

order_formulas = {
    'K': (cost_lookup('商家编码', '$E{r}'), MONEY),
    'L': (cost_lookup('SKU ID', '$D{r}'), MONEY),
    'M': (cost_lookup('商品ID', '$C{r}'), MONEY),
    'N': ('=IF($A{r}="","",IF($K{r}<>"",$K{r},IF($L{r}<>"",$L{r},IF($M{r}<>"",$M{r},""))))', MONEY),
    'O': ('=IF($A{r}="","",IF($K{r}<>"","商家编码",IF($L{r}<>"","SKU ID",IF($M{r}<>"","商品ID","缺失"))))', None),
    'P': ('=IF($A{r}="","",IF($N{r}="","是","否"))', None),
    'Q': (f'=IF($A{{r}}="","",IF($P{{r}}="是",0,IF($H{{r}}="发货前退款",0,IF(AND($H{{r}}="退货退款",$J{{r}}="是"),$N{{r}}*$F{{r}}*(1-{P_RECOVER}),$N{{r}}*$F{{r}}))))', MONEY),
    'R': ('=IF($A{r}="","",IF(OR($H{r}="发货前退款",$H{r}="仅退款",$H{r}="退货退款"),0,IF($H{r}="部分退款",$G{r}-$I{r},$G{r})))', MONEY),
    'S': (f'=IF($A{{r}}="","",{fee_base}*{P_TECH})', MONEY),
    'T': (f'=IF($A{{r}}="","",{fee_base}*{P_COMM})', MONEY),
    'U': (f'=IF($A{{r}}="","",{P_INS})', MONEY),
    'V': (f'=IF($A{{r}}="","",IF($H{{r}}="发货前退款",0,{P_WAYBILL}))', MONEY),
    'W': (f'=IF($A{{r}}="","",IF($H{{r}}="发货前退款",0,$F{{r}}*{P_PACK}))', MONEY),
    'X': (f'=IF($A{{r}}="","",IF({day_income}=0,0,{day_spend}*$G{{r}}/{day_income}))', MONEY),
    'Y': (f'=IF($A{{r}}="","",IF({n_prod}>={P_MIN_SAMPLE},{refund_count_prod}/{n_prod},{P_STORE_RATE}))', PCT),
    'Z': (f'=IF($A{{r}}="","",IF({has_refund},0,$Y{{r}}*($G{{r}}-IF({P_FEE_REFUND}="是",$G{{r}}*({P_TECH}+{P_COMM}),0))))', MONEY),
    'AA': ('=IF($A{r}="","",$R{r}-$Q{r}-$S{r}-$T{r}-$U{r}-$V{r}-$W{r}-$X{r}-$Z{r})', MONEY),
    'AB': ('=IF($A{r}="","",$AA{r}+$X{r})', MONEY),
    'AC': (f'=IF($A{{r}}="","",IF(COUNTIF(账单!$B${FIRST}:$B${LAST_BILL},$A{{r}})=0,"",SUMIFS(账单!$D${FIRST}:$D${LAST_BILL},账单!$B${FIRST}:$B${LAST_BILL},$A{{r}})))', MONEY),
    'AD': ('=IF(OR($A{r}="",$AC{r}=""),"",$AC{r}-$Q{r}-$V{r}-$W{r}-$X{r})', MONEY),
    'AE': ('=IF(OR($A{r}="",$AD{r}=""),"",$AD{r}-$AA{r})', MONEY),
}
for col, (tpl, fmt) in order_formulas.items():
    idx = sum((ord(ch) - 64) * 26 ** i for i, ch in enumerate(reversed(col)))
    formula_block(ws, idx, FIRST, LAST_ORDER, tpl, fmt)

order_examples = [
    # 订单号, 日期, 商品, SKU, 商家编码, 数量, 收入, 退款类型, 退款金额, 已退回
    ('ORD-0001', '2026-09-05', 'G-100', 'SKU-A1', 'MC-001', 1, 50, '无', None, None),
    ('ORD-0002', '2026-09-15', 'G-100', 'SKU-A1', 'MC-001', 2, 100, '无', None, None),
    ('ORD-0003', '2026-09-15', 'G-200', 'SKU-B1', None, 1, 30, '仅退款', None, None),
    ('ORD-0004', '2026-09-15', 'G-200', 'SKU-B1', None, 1, 30, '退货退款', None, '是'),
    ('ORD-0005', '2026-09-16', 'G-300', 'SKU-C1', None, 3, 45, '部分退款', 10, None),
    ('ORD-0006', '2026-09-16', 'G-999', 'SKU-Z9', None, 1, 20, '无', None, None),
]

# ======================================================================
# 推广
# ======================================================================
ws = sheet('推广', '按「计划—商品—日」一行，从推广报表粘贴（全站、搜索、场景推广都放在这里）。')
header(ws, [
    ('计划ID', 16, 'in', None),
    ('计划名称', 20, 'in', None),
    ('计划类型', 10, 'in', '全站 / 搜索 / 场景'),
    ('商品ID', 14, 'in', None),
    ('日期', 12, 'in', None),
    ('花费', 11, 'in', None),
    ('推广成交额', 12, 'in', 'M0 校准 C8：取推广报表中的推广成交额'),
    ('商品推广前利润率', 13, 'calc', '来自「保本ROI」页；该商品没有列进去时为空'),
    ('成交额×利润率', 13, 'calc', '用于计划保本 ROI（FR-013）'),
])
for col, fmt in [(1, TEXT), (2, None), (3, None), (4, TEXT), (5, DATE), (6, MONEY), (7, MONEY)]:
    input_block(ws, col, FIRST, LAST_PROMO, fmt)
list_validation(ws, ['全站', '搜索', '场景'], f'C{FIRST}:C{LAST_PROMO}')
formula_block(ws, 8, FIRST, LAST_PROMO,
              f'=IF($A{{r}}="","",IFERROR(IF(INDEX(保本ROI!$D${FIRST}:$D${LAST_LIST},MATCH($D{{r}},保本ROI!$A${FIRST}:$A${LAST_LIST},0))="","",INDEX(保本ROI!$D${FIRST}:$D${LAST_LIST},MATCH($D{{r}},保本ROI!$A${FIRST}:$A${LAST_LIST},0))),""))', PCT)
formula_block(ws, 9, FIRST, LAST_PROMO, '=IF(OR($A{r}="",$H{r}=""),"",$G{r}*$H{r})', MONEY)
promo_examples = [
    ('PLAN-1', '搜索-主推', '搜索', 'G-100', '2026-09-15', 30, 90),
    ('PLAN-1', '搜索-主推', '搜索', 'G-100', '2026-09-05', 10, 50),
    ('PLAN-2', '全站-清仓', '全站', 'G-300', '2026-09-16', 12, 45),
    ('PLAN-3', '场景-测试', '场景', 'G-500', '2026-09-16', 8, 0),
]

# ======================================================================
# 账单
# ======================================================================
ws = sheet('账单', '资金明细 / 对账中心的每一笔流水。费用类型按 M0 校准 B10 的对照表填写。')
header(ws, [
    ('流水号', 18, 'in', None),
    ('订单号', 22, 'in', '店铺级费用（如服务费）可以为空'),
    ('费用类型', 12, 'in', '收入 / 技术服务费 / 类目扣点 / 运费险 / 其他'),
    ('金额', 12, 'in', '收入为正、扣费为负'),
    ('发生日期', 12, 'in', None),
    ('平台原始类型', 20, 'in', '账单中的原文，用来整理 B10 的对照表'),
    ('匹配到订单', 10, 'calc', 'FR-015：对不上的流水计入店铺层面的其他费用'),
])
for col, fmt in [(1, TEXT), (2, TEXT), (3, None), (4, MONEY), (5, DATE), (6, None)]:
    input_block(ws, col, FIRST, LAST_BILL, fmt)
list_validation(ws, ['收入', '技术服务费', '类目扣点', '运费险', '其他'], f'C{FIRST}:C{LAST_BILL}')
formula_block(ws, 7, FIRST, LAST_BILL,
              f'=IF($A{{r}}="","",IF(AND($B{{r}}<>"",COUNTIF(订单!$A${FIRST}:$A${LAST_ORDER},$B{{r}})>0),"是","否"))', None)
bill_examples = [
    ('F-0001', 'ORD-0001', '收入', 50, '2026-09-12', '交易收入'),
    ('F-0002', 'ORD-0001', '技术服务费', -0.30, '2026-09-12', '技术服务费'),
    ('F-0003', None, '其他', -5, '2026-09-20', '店铺服务费'),
]

# ======================================================================
# 保本ROI
# ======================================================================
ws = sheet('保本ROI', '第一列列出要看的商品 ID（通常是有推广的商品）。统计期为「订单」页中的全部订单。')
header(ws, [
    ('商品ID', 16, 'in', None),
    ('有效收入（有成本订单）', 16, 'calc', None),
    ('推广前利润', 13, 'calc', None),
    ('推广前利润率', 13, 'calc', 'Σ推广前利润 ÷ Σ有效收入（research R8）'),
    ('保本 ROI', 11, 'calc', '1 ÷ 推广前利润率（FR-009）'),
    ('说明', 16, 'calc', 'FR-010'),
])
input_block(ws, 1, FIRST, LAST_LIST, TEXT)
formula_block(ws, 2, FIRST, LAST_LIST,
              f'=IF($A{{r}}="","",SUMIFS(订单!$R${FIRST}:$R${LAST_ORDER},订单!$C${FIRST}:$C${LAST_ORDER},$A{{r}},订单!$P${FIRST}:$P${LAST_ORDER},"否"))', MONEY)
formula_block(ws, 3, FIRST, LAST_LIST,
              f'=IF($A{{r}}="","",SUMIFS(订单!$AB${FIRST}:$AB${LAST_ORDER},订单!$C${FIRST}:$C${LAST_ORDER},$A{{r}},订单!$P${FIRST}:$P${LAST_ORDER},"否"))', MONEY)
formula_block(ws, 4, FIRST, LAST_LIST, '=IF(OR($A{r}="",$B{r}=0),"",$C{r}/$B{r})', PCT)
formula_block(ws, 5, FIRST, LAST_LIST, '=IF(OR($A{r}="",$D{r}=""),"",IF($D{r}<=0,"",1/$D{r}))', ROI)
formula_block(ws, 6, FIRST, LAST_LIST,
              '=IF($A{r}="","",IF($D{r}="","数据不足",IF($D{r}<=0,"不推广也亏损","")))', None)
list_examples = ['G-100', 'G-300']

# ======================================================================
# 计划盈亏
# ======================================================================
ws = sheet('计划盈亏', '第一列列出推广计划 ID。「卖家是否认可」一列请卖家逐条填写（M0 判断点 A3）。')
header(ws, [
    ('计划ID', 16, 'in', None),
    ('计划名称', 20, 'calc', None),
    ('花费', 11, 'calc', None),
    ('推广成交额', 12, 'calc', None),
    ('实际 ROI', 10, 'calc', '推广成交额 ÷ 花费'),
    ('Σ成交额×利润率', 14, 'calc', None),
    ('缺少利润率的商品行数', 12, 'calc', '> 0 时判定为「未知」：请把这些商品加到「保本ROI」页'),
    ('计划保本 ROI', 12, 'calc', 'Σ成交额 ÷ Σ(成交额×利润率)（FR-013）'),
    ('判定', 12, 'calc', 'FR-011'),
    ('估算亏损', 11, 'calc', '花费 − Σ(成交额×利润率)'),
    ('每花 100 元亏', 11, 'calc', None),
    ('建议最低目标 ROI', 12, 'calc', '只给建议，不会去修改后台（FR-012）'),
    ('卖家是否认可', 11, 'in', '是 / 否'),
])
input_block(ws, 1, FIRST, LAST_LIST, TEXT)
input_block(ws, 13, FIRST, LAST_LIST, None)
list_validation(ws, ['是', '否'], f'M{FIRST}:M{LAST_LIST}')
PR = '推广'
plan_f = {
    2: (f'=IF($A{{r}}="","",IFERROR(INDEX({PR}!$B${FIRST}:$B${LAST_PROMO},MATCH($A{{r}},{PR}!$A${FIRST}:$A${LAST_PROMO},0)),""))', None),
    3: (f'=IF($A{{r}}="","",SUMIFS({PR}!$F${FIRST}:$F${LAST_PROMO},{PR}!$A${FIRST}:$A${LAST_PROMO},$A{{r}}))', MONEY),
    4: (f'=IF($A{{r}}="","",SUMIFS({PR}!$G${FIRST}:$G${LAST_PROMO},{PR}!$A${FIRST}:$A${LAST_PROMO},$A{{r}}))', MONEY),
    5: ('=IF(OR($A{r}="",$C{r}=0),"",$D{r}/$C{r})', ROI),
    6: (f'=IF($A{{r}}="","",SUMIFS({PR}!$I${FIRST}:$I${LAST_PROMO},{PR}!$A${FIRST}:$A${LAST_PROMO},$A{{r}}))', MONEY),
    7: (f'=IF($A{{r}}="","",COUNTIFS({PR}!$A${FIRST}:$A${LAST_PROMO},$A{{r}},{PR}!$H${FIRST}:$H${LAST_PROMO},""))', '0'),
    8: ('=IF(OR($A{r}="",$G{r}>0,$D{r}=0),"",IF($F{r}<=0,"",$D{r}/$F{r}))', ROI),
    9: ('=IF($A{r}="","",IF($C{r}=0,"无花费",IF($D{r}=0,"有花费无成交",IF($G{r}>0,"未知",IF($F{r}<=0,"亏钱",IF(ABS($E{r}-$H{r})<=0.1*$H{r},"接近保本",IF($E{r}<$H{r},"亏钱","盈利")))))))', None),
    10: ('=IF($A{r}="","",IF(OR($I{r}="亏钱",$I{r}="有花费无成交"),$C{r}-$F{r},""))', MONEY),
    11: ('=IF(OR($A{r}="",$J{r}=""),"",$J{r}/$C{r}*100)', MONEY),
    12: ('=IF($A{r}="","",IF($I{r}<>"亏钱","",IF($H{r}="","不推广也亏损",ROUNDUP($H{r},2))))', ROI),
}
for col, (tpl, fmt) in plan_f.items():
    formula_block(ws, col, FIRST, LAST_LIST, tpl, fmt)
plan_examples = [('PLAN-1', '是'), ('PLAN-2', None), ('PLAN-3', None)]

# ======================================================================
# 汇总
# ======================================================================
ws = sheet('汇总', '用来和卖家自己算的利润对比（M0 判断点 A2：差异 ≤ 1%）。')
ws.column_dimensions['A'].width = 3
ws.column_dimensions['B'].width = 34
ws.column_dimensions['C'].width = 16
ws.column_dimensions['D'].width = 64
O = '订单'
o = lambda col: f'{O}!${col}${FIRST}:${col}${LAST_ORDER}'
with_cost = f'{o("P")},"否"'
summary = [
    ('订单数', f'=COUNTIF({o("A")},"<>")', '0', None),
    ('成本缺失订单数', f'=COUNTIF({o("P")},"是")', '0', '> 0 时请到「成本表」补录'),
    ('成本覆盖率', f'=IF(SUM({o("G")})=0,0,SUMIFS({o("G")},{with_cost})/SUM({o("G")}))', PCT, '有成本订单的收入 ÷ 全部收入（FR-003）；低于 95% 时利润不可信'),
    ('有效收入（有成本订单）', f'=SUMIFS({o("R")},{with_cost})', MONEY, None),
    ('商品成本', f'=SUMIFS({o("Q")},{with_cost})', MONEY, None),
    ('技术服务费', f'=SUMIFS({o("S")},{with_cost})', MONEY, None),
    ('类目扣点', f'=SUMIFS({o("T")},{with_cost})', MONEY, None),
    ('运费险', f'=SUMIFS({o("U")},{with_cost})', MONEY, None),
    ('面单', f'=SUMIFS({o("V")},{with_cost})', MONEY, None),
    ('包材赠品', f'=SUMIFS({o("W")},{with_cost})', MONEY, None),
    ('推广分摊', f'=SUMIFS({o("X")},{with_cost})', MONEY, None),
    ('预估售后损耗', f'=SUMIFS({o("Z")},{with_cost})', MONEY, None),
    ('预估利润（有成本订单）', f'=SUMIFS({o("AA")},{with_cost})', MONEY, None),
    ('推广花费合计', f'=SUM(推广!$F${FIRST}:$F${LAST_PROMO})', MONEY, None),
    ('未分摊推广费', f'=C18-SUM({o("X")})', MONEY, '商品当天没有订单的推广花费，计入店铺层面（FR-007）'),
    ('店铺预估利润', '=C17-C19', MONEY, '预估利润 − 未分摊推广费'),
    ('平台结算净额合计', f'=SUMIFS({o("AC")},{with_cost})', MONEY, '有账单流水、且有成本的订单'),
    ('实际利润合计（已对账订单）', f'=SUMIFS({o("AD")},{with_cost})', MONEY, None),
    ('未匹配的账单流水', f'=SUMIFS(账单!$D${FIRST}:$D${LAST_BILL},账单!$G${FIRST}:$G${LAST_BILL},"否")', MONEY, 'FR-015：计入店铺层面的其他费用'),
    ('卖家自己算的月利润', None, MONEY, '请卖家填写（口径：同一个月、同一家店）'),
    ('差异', '=IF(OR(C24="",C24=0),"",(C20-C24)/ABS(C24))', PCT, '(店铺预估利润 − 卖家自算) ÷ |卖家自算|'),
    ('A2 判定', '=IF(C25="","待填写",IF(ABS(C25)<=0.01,"✓ 差异在 1% 以内","✗ 差异超过 1%：请逐项核对费用"))', None, None),
    ('亏钱计划数', '=COUNTIF(计划盈亏!$I$5:$I$304,"亏钱")', '0', None),
    ('卖家认可的亏钱计划数', '=COUNTIFS(计划盈亏!$I$5:$I$304,"亏钱",计划盈亏!$M$5:$M$304,"是")', '0', None),
    ('A3 认可率', '=IF(COUNTIFS(计划盈亏!$I$5:$I$304,"亏钱",计划盈亏!$M$5:$M$304,"<>")=0,"待填写",C28/COUNTIFS(计划盈亏!$I$5:$I$304,"亏钱",计划盈亏!$M$5:$M$304,"<>"))', PCT, '只统计卖家已经回答的亏钱计划；目标 ≥ 80%（005 SC-005）'),
]
for i, (name, formula, fmt, note) in enumerate(summary):
    r = FIRST + i
    ws.cell(row=r, column=2, value=name).font = F_BODY
    c = ws.cell(row=r, column=3, value=formula)
    if formula is None:
        c.font = F_INPUT
        c.fill = FILL_INPUT
    else:
        c.font = F_CALC
    if fmt:
        c.number_format = fmt
    if note:
        ws.cell(row=r, column=4, value=note).font = F_NOTE
    for col in (2, 3, 4):
        ws.cell(row=r, column=col).border = BORDER
for r in (17, 20, 26, 29):
    ws.cell(row=r, column=2).font = Font(name=FONT, size=10, bold=True)
    ws.cell(row=r, column=3).font = Font(name=FONT, size=10, bold=True)

# ======================================================================
# 示例数据
# ======================================================================
from datetime import date


def d(s):
    y, m, dd = map(int, s.split('-'))
    return date(y, m, dd)


def put_rows(ws, rows, date_cols=()):
    for i, row in enumerate(rows):
        for j, v in enumerate(row):
            if v is None:
                continue
            ws.cell(row=FIRST + i, column=j + 1, value=d(v) if (j + 1) in date_cols else v)


put_rows(wb['成本表'], cost_examples, date_cols=(4,))
put_rows(wb['订单'], order_examples, date_cols=(2,))
put_rows(wb['推广'], promo_examples, date_cols=(5,))
put_rows(wb['账单'], bill_examples, date_cols=(5,))
put_rows(wb['保本ROI'], [(x,) for x in list_examples])
for i, (pid, agree) in enumerate(plan_examples):
    wb['计划盈亏'].cell(row=FIRST + i, column=1, value=pid)
    if agree:
        wb['计划盈亏'].cell(row=FIRST + i, column=13, value=agree)

wb['汇总']['C24'] = None

order = ['说明', '参数', '成本表', '订单', '推广', '账单', '保本ROI', '计划盈亏', '汇总']
wb._sheets = [wb[n] for n in order]
from openpyxl.workbook.properties import CalcProperties
wb.calculation = CalcProperties(fullCalcOnLoad=True)
wb.save(OUT)
print(OUT)
