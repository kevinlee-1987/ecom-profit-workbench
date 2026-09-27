/** 利润引擎输入不合法：缺字段或类型不符（宪章原则 IV）。这类错误不重试，直接告警。 */
export class ProfitInputError extends Error {
  readonly entity: string;
  readonly field: string;
  readonly recordId: string;

  /**
   * @param detail 为空表示字段缺失；否则是格式或取值不合法的说明
   */
  constructor(entity: string, field: string, recordId: string, detail?: string) {
    super(
      detail === undefined
        ? `${entity} ${recordId} 缺少字段 ${field}`
        : `${entity} ${recordId} 的字段 ${field} 不合法：${detail}`,
    );
    this.name = 'ProfitInputError';
    this.entity = entity;
    this.field = field;
    this.recordId = recordId;
  }
}

/** 非法的利润状态迁移（FR-018） */
export class InvalidTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTransitionError';
  }
}
