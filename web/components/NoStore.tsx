/** 按店铺操作的页面还没有选中店铺时的提示：有店铺时在右上角选择，没有店铺时先连接插件绑定 */
export function NoStore() {
  return (
    <div className="rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center text-sm text-gray-600">
      <p className="font-medium text-gray-800">请先在右上角选择店铺</p>
      <p className="mt-1">
        还没有店铺？
        <a href="/extension/connect" className="text-blue-700 underline">
          安装并连接插件
        </a>
        ，在平台的商家后台（拼多多、淘宝、天猫）登录后即可绑定。
      </p>
    </div>
  );
}
