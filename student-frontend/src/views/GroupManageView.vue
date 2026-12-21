<template>
  <div class="h-full flex flex-col">
    <!-- 顶部标题栏（与其他页面统一） -->
    <div class="w-full bg-surface shadow-md rounded-xl mb-6 px-5 py-3 border border-border min-h-[4.5rem] flex items-center">
      <h1 class="text-2xl font-bold text-text flex items-center gap-2"><IconGlyph name="group" /> 分组管理</h1>
    </div>

    <!-- 维度 tab 切换（用 Tabs 组件） + 添加组 -->
    <Tabs :tabs="dimTabs" :model-value="activeDimId || ''" @update:model-value="onTab">
      <template #extra>
        <button @click="openAddDim" class="px-4 py-2 text-sm rounded-xl bg-primary text-text-inverse transition-theme hover:bg-primary-hover">+ 添加组</button>
      </template>
    </Tabs>

    <!-- 小组管理标题 + 操作按钮行（预留固定高度，避免 v-if 按钮加载后填充/换行引起下方位移/CLS） -->
    <h2 class="text-xl font-semibold text-text mb-4 flex items-center gap-2 min-h-7"><IconGlyph name="box" :size="20" /> 小组管理</h2>
    <div class="opbar flex flex-nowrap items-center gap-3 mb-4 overflow-x-auto shrink-0">
      <button v-if="activeDim" @click="openSettings" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme flex items-center gap-1.5" title="当前维度设置"><IconGlyph name="settings" :size="14" tint="current" /> 设置</button>
      <button @mouseenter="prefetch(loadSmartGroupDialog)" @click="onSmartGroup" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme flex items-center gap-1.5"><IconGlyph name="brain" :size="14" tint="current" /> 智能分组</button>
      <button @click="loadAll" class="bg-text-muted hover:bg-text-secondary text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 btn-refresh transition-theme">
        <IconGlyph name="refresh" :size="14" tint="current" /> 刷新
      </button>
      <button v-if="activeDim" @click="importVisible = true" @mouseenter="prefetch(loadImportExcel)" class="bg-warning hover:bg-warning-hover text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 transition-theme">
        <IconGlyph name="download" :size="14" tint="current" /> 从表格批量导入
      </button>
      <button @mouseenter="prefetch(loadExportExcel)" @click="openExport" class="bg-warning hover:bg-warning-hover text-text-inverse px-4 py-2 rounded flex items-center gap-1.5 transition-theme">
        <IconGlyph name="download" :size="14" tint="current" /> 导出分组
      </button>
    </div>

    <!-- 内容区：不再用玻璃面板包裹（面板内放 EmptySnapshot 会面板套面板、两层毛玻璃），
         与值日页同构：卡片/空态自带 bg-surface，直接放在页面底色上即为单层玻璃。
         仅保留 flex-1 min-h-0 撑满剩余高度、内部滚动这些布局职责。 -->
    <div class="flex-1 min-h-0 flex flex-col relative">

    <!-- 空状态：占满 flex-1 区域，与有数据网格同高，避免 空态↔数据 切换引起 CLS -->
    <div v-if="dimensions.length === 0" class="flex-1 flex flex-col items-center justify-center text-center text-text-muted">
      <p class="text-lg mb-2">还没有任何分组维度</p>
      <p class="text-sm">点击上方「添加组」创建一个分组维度（如：宿舍管理、学习小组）。</p>
    </div>

    <!-- 内置宿舍维度：一个宿舍都没有时的面板级空态。
         内置宿舍组**没有「＋ 添加小组」入口**（那个卡片只存在于普通维度分支），
         宿舍数只能在「分组设置」里改（男生/女生宿舍数），所以引导按钮直接指过去，
         否则用户对着空面板没有任何出路。
         flex-1 让空态与有数据的网格占同高，切换时不跳。 -->
    <EmptySnapshot
      v-else-if="active && active.dimension.is_default && !(active.groups || []).length"
      class="flex-1"
      icon="home"
      text="还没有宿舍分组"
      min-height="220px"
      action-text="去设置"
      action-icon="settings"
      secondary-action-text="从表格批量导入"
      secondary-action-icon="download"
      @action="openSettings"
      @secondary-action="openImportDialog"
    />

    <!-- 分组卡片网格（仅内置宿舍维度：男女分区列）。
         这里必须带 is_default 判断：下面的「普通维度空态」与「普通维度网格」
         是同级 v-else-if / v-else，若本分支写成 v-else-if="active" 会把它们全部截断成死代码。
         玻璃外观挂在本分支自身（bg-surface 面板），空态分支不带玻璃、直接在页面底色上，
         这样有数据时有面板包着、空态时是单层玻璃卡片，两层玻璃只出现一次。 -->
    <div v-else-if="active && active.dimension.is_default" :ref="setPanelScroll" class="grp-scroll bg-surface shadow-md rounded-xl border border-border px-6 py-5 flex-1 min-h-0 overflow-auto pr-1">
      <div v-if="active.dimension.is_default" class="grid grid-cols-2 gap-x-8 gap-y-5 w-full">
      <!-- 男生/女生两个分区列 -->
      <div v-for="sec in genderSections" :key="sec.title" class="flex flex-col min-w-0">
        <h4 class="text-sm font-semibold text-text mb-3">{{ sec.title }}</h4>
        <!-- 单个性别分区没有宿舍：同样是空态，但不给按钮 ——
             面板级空态负责指路（去设置），这里只作分区内的说明，
             否则两个分区各挂一个「去设置」会显得啰嗦。
             空分组只能靠「设置」里的男/女生宿舍数产生，内置宿舍组没有「＋ 添加小组」入口。 -->
        <EmptySnapshot
          v-if="!sec.groups.length"
          class="flex-1"
          :icon="sec.icon"
          :text="`还没有${sec.title}`"
          min-height="140px"
        />
        <div class="flex flex-col gap-4">
          <!-- 单个宿舍小组小表格卡片 -->
          <div
            v-for="g in sec.groups" :key="g.id"
            :data-row-id="g.id"
            class="grp-card bg-surface rounded-xl border border-border overflow-hidden w-full flex flex-col relative"
          >
            <div class="flex items-center justify-between px-3 py-2 bg-primary/5 border-b border-border">
              <input v-model="g.name" @focus="captureGroupOld(g)" @change="renameGroup(g)" class="bg-transparent text-text font-semibold text-sm w-full mr-2 outline-none focus:bg-bg px-1 py-0.5 rounded" :aria-label="`组名：${g.name}`" />
              <div class="flex items-center gap-1 flex-shrink-0">
                <button @click="addMember(g)" title="添加成员" class="btn-plain grp-btn">＋</button>
                <button @click="confirmDeleteGroup(g)" title="删除小组" class="btn-plain grp-btn grp-btn-del">✕</button>
              </div>
            </div>
            <div :ref="el => setGroupScroll(g.id, el)" class="overflow-x-auto overflow-y-auto max-h-[260px] pr-2.5 app-custom-scroll">
              <table class="w-full text-sm">
                <thead>
                  <tr class="text-text-muted text-sm border-b border-border">
                    <th class="sticky top-0 z-10 grp-th w-6"></th>
                    <th class="sticky top-0 z-10 grp-th text-left font-medium px-3 py-1.5 w-16 whitespace-nowrap">序号</th>
                    <th class="sticky top-0 z-10 grp-th text-left font-medium px-3 py-1.5">成员</th>
                    <th class="sticky top-0 z-10 grp-th text-left font-medium px-3 py-1.5">备注</th>
                    <th class="sticky top-0 z-10 grp-th w-7"></th>
                  </tr>
                </thead>
                <tbody :data-gid="g.id">
                  <tr
                    v-for="(m, i) in g.members"
                    :key="m._local ? `_${g.id}_${m._local}` : m.id"
                    :data-mkey="m._local ? 'l_' + m._local : m.id"
                    :data-index="i"
                    :class="'cursor-grab ' + (i === 0 ? 'bg-info/5 border-b border-border' : 'border-b border-border/60 last:border-0')"
                  >
                    <td class="px-1 w-6 text-center text-text-secondary cursor-grab select-none" @mousedown="onMemberHandleDown($event, g, m, i)">⠿</td>
                    <td class="px-3 py-1.5">
                      <span v-if="i === 0" class="grp-member-num text-info font-medium whitespace-nowrap">{{ memberNumText(g, i) }}</span>
                      <span v-else class="grp-member-num text-text-muted tabular-nums">{{ memberNumText(g, i) }}</span>
                    </td>
                    <td class="px-3 py-1.5">
                      <input v-model="m.member_name" @input="onMemberInput(m, $event)" @focus="captureMemberOld(m)" @keydown="onMemberKeydown(m, $event)" @change="commitMember(m)" @blur="onMemberBlur(m)" :placeholder="i === 0 ? '' : '成员'" aria-label="成员姓名" :ref="(el) => setMemberInput(m, el)" :class="'bg-transparent w-full outline-none focus:bg-bg px-1 py-0.5 rounded ' + (i === 0 ? 'text-text font-medium' : 'text-text')" />
                    </td>
                    <td class="px-3 py-1.5">
                      <input v-model="m.remark" @focus="captureMemberOld(m)" @change="commitMember(m)" placeholder="备注" class="bg-transparent text-text-muted w-full outline-none focus:bg-bg px-1 py-0.5 rounded" aria-label="备注"/>
                    </td>
                    <td class="px-1 text-right">
                      <button @click="removeMember(g, m)" title="移除" class="btn-plain grp-btn-sm grp-btn-del">✕</button>
                    </td>
                  </tr>
                  <tr v-if="g.members.length === 0">
                    <td colspan="5" class="px-3 py-3 text-center text-text-muted text-xs">暂无成员，点击卡片右上角"＋"添加</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <!-- 成员表：细滑块 + 淡入；卡片 relative，右侧 10px 内边距给轨道让位 -->
            <CustomScrollbar
              v-if="groupScrollEls[g.id]"
              :target="groupScrollEls[g.id]"
              compact
              :arrows="false"
              auto-hide
              :min-thumb="20"
            />
          </div>
        </div>
      </div>
    </div>
    </div><!-- 宿舍网格容器结束：普通维度的空态与网格必须是这里的顶层兄弟，否则会被本容器的 v-else-if 拦截成死代码 -->

    <!-- 普通维度：组数未设置（没有任何小组）时的空态。
         小组由设置里的「组数」批量产生（组数增减自动补充/删除小组）。
         注意网格里那个「＋ 添加小组」虚线按钮也挂在 v-else 网格内，
         0 组时整块网格连同按钮都不渲染，用户看到的是空面板，所以必须先指路「去设置」。
         flex-1 让空态与有数据的网格占同高，切换时不跳。 -->
    <EmptySnapshot
      v-else-if="active && !(active.groups || []).length"
      class="flex-1"
      icon="box"
      text="还没有设置组数"
      min-height="220px"
      action-text="去设置"
      action-icon="settings"
      secondary-action-text="从表格批量导入"
      secondary-action-icon="download"
      @action="openSettings"
      @secondary-action="openImportDialog"
    />

    <!-- 普通维度：单一横排网格 + 添加小组。玻璃外观挂本分支（同宿舍分支的口径）。
         用 auto-fill + minmax 而不是 flex-wrap + 固定 320px：卡片定宽时 880px 的容器只放得下 2 个
         （320×3+16×2=992 溢出），右侧空出一大片；改成自适应后同样宽度能排 3 个，窗口拉宽自动加列。 -->
    <div v-else :ref="setPanelScroll" class="grp-scroll bg-surface shadow-md rounded-xl border border-border px-6 py-5 grid gap-4 content-start overflow-auto flex-1 min-h-0" style="grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));">
      <div
        v-for="g in active.groups" :key="g.id"
        :data-row-id="g.id"
        class="grp-card bg-surface rounded-xl border border-border overflow-hidden w-full min-w-0 flex flex-col relative"
      >
        <div class="flex items-center justify-between px-3 py-2 bg-primary/5 border-b border-border">
          <input v-model="g.name" @focus="captureGroupOld(g)" @change="renameGroup(g)" class="bg-transparent text-text font-semibold text-sm w-full mr-2 outline-none focus:bg-bg px-1 py-0.5 rounded" :aria-label="`组名：${g.name}`" />
          <div class="flex items-center gap-1 flex-shrink-0">
            <button @click="addMember(g)" title="添加成员" class="btn-plain grp-btn">＋</button>
            <button @click="confirmDeleteGroup(g)" title="删除小组" class="btn-plain grp-btn grp-btn-del">✕</button>
          </div>
        </div>
        <div :ref="el => setGroupScroll(g.id, el)" class="overflow-x-auto overflow-y-auto max-h-[260px] pr-2.5 app-custom-scroll">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-text-muted text-sm border-b border-border">
                <th class="sticky top-0 z-10 grp-th w-6"></th>
                <th class="sticky top-0 z-10 grp-th text-left font-medium px-3 py-1.5 w-16 whitespace-nowrap">序号</th>
                <th class="sticky top-0 z-10 grp-th text-left font-medium px-3 py-1.5">成员</th>
                <th class="sticky top-0 z-10 grp-th text-left font-medium px-3 py-1.5">备注</th>
                <th class="sticky top-0 z-10 grp-th w-7"></th>
              </tr>
            </thead>
            <tbody :data-gid="g.id">
              <tr
                v-for="(m, i) in g.members"
                :key="m._local ? `_${g.id}_${m._local}` : m.id"
                :data-mkey="m._local ? 'l_' + m._local : m.id"
                :data-index="i"
                :class="'cursor-grab ' + (i === 0 ? 'bg-info/5 border-b border-border' : 'border-b border-border/60 last:border-0')"
              >
                <td class="px-1 w-6 text-center text-text-secondary cursor-grab select-none" @mousedown="onMemberHandleDown($event, g, m, i)">⠿</td>
                <td class="px-3 py-1.5">
                  <span v-if="i === 0" class="grp-member-num text-info font-medium whitespace-nowrap">{{ memberNumText(g, i) }}</span>
                  <span v-else class="grp-member-num text-text-muted tabular-nums">{{ memberNumText(g, i) }}</span>
                </td>
                <td class="px-3 py-1.5">
                  <input v-model="m.member_name" @input="onMemberInput(m, $event)" @focus="captureMemberOld(m)" @keydown="onMemberKeydown(m, $event)" @change="commitMember(m)" @blur="onMemberBlur(m)" :placeholder="i === 0 ? '' : '成员'" aria-label="成员姓名" :ref="(el) => setMemberInput(m, el)" :class="'bg-transparent w-full outline-none focus:bg-bg px-1 py-0.5 rounded ' + (i === 0 ? 'text-text font-medium' : 'text-text')" />
                </td>
                <td class="px-3 py-1.5">
                  <input v-model="m.remark" @focus="captureMemberOld(m)" @change="commitMember(m)" placeholder="备注" class="bg-transparent text-text-muted w-full outline-none focus:bg-bg px-1 py-0.5 rounded" aria-label="备注"/>
                </td>
                <td class="px-1 text-right">
                  <button @click="removeMember(g, m)" title="移除" class="btn-plain grp-btn-sm grp-btn-del">✕</button>
                </td>
              </tr>
              <tr v-if="g.members.length === 0">
                <td colspan="5" class="px-3 py-3 text-center text-text-muted text-xs">暂无成员，点击卡片右上角"＋"添加</td>
              </tr>
            </tbody>
          </table>
        </div>
        <!-- 成员表：细滑块 + 淡入；卡片 relative，右侧 10px 内边距给轨道让位 -->
        <CustomScrollbar
          v-if="groupScrollEls[g.id]"
          :target="groupScrollEls[g.id]"
          compact
          :arrows="false"
          auto-hide
          :min-thumb="20"
        />
      </div>

      <!-- 添加小组卡片 -->
      <button @click="openAddGroup" class="w-full min-h-[7rem] rounded-xl border-2 border-dashed border-amber-400/60 bg-amber-300/10 text-amber-600 hover:bg-amber-300/20 hover:text-amber-700 hover:border-amber-500 transition-theme grid place-items-center cursor-pointer">
        ＋ 添加小组
      </button>
    </div>
    <!-- 内容面板的纵向 + 横向滚动条：面板自己的原生滚动条已在 .grp-scroll 里收掉，
         统一由 CustomScrollbar 绘制（完整版：12px 轨道 + 上下/左右箭头）。
         覆盖层必须与目标面板同级（本容器 relative），否则会跟着面板内容一起滚。 -->
    <CustomScrollbar v-if="panelScrollEl" :target="panelScrollEl" />
    <CustomScrollbar v-if="panelScrollEl" :target="panelScrollEl" horizontal />
    </div><!-- 内容区结束 -->

    <!-- ============ 添加组（新增分组）弹窗 ============ -->
    <DialogShell :visible="showAddDim" :z-index="10003" @overlay="showAddDim = false">
      <div class="bg-surface p-6 rounded-xl w-[26rem] shadow-card dialog-card border border-border">
        <h3 class="text-lg font-bold text-text mb-4">新建分组</h3>
        <label class="block text-sm text-text-secondary mb-1">组名</label>
        <input v-model="addDimForm.name" placeholder="如：宿舍管理" class="border border-border bg-surface text-text px-3 py-2 rounded w-full mb-4" aria-label="如：宿舍管理"/>
        <label class="block text-sm text-text-secondary mb-1">组名排序</label>
        <AppSelect v-model="addDimForm.name_rule" aria-label="组名排序" class="w-full" :options="[{value:'custom',label:'自定义'},{value:'cn',label:'第一组，第二组，第三组…'},{value:'num',label:'第1组，第2组，第3组…'},{value:'prefix_cn',label:'{组名} 第一组，{组名} 第二组，{组名} 第三组'},{value:'prefix_num',label:'{组名} 第1组，{组名} 第2组，{组名} 第3组'}]" />
        <p v-if="addDimForm.name_rule !== 'custom'" class="text-xs text-text-muted mb-4 mt-1">初始化小组时将按此规则自动生成组名</p>
        <div v-else class="mb-4"></div>
        <div class="grid grid-cols-2 gap-3 mb-4">
          <div>
            <label class="block text-sm text-text-secondary mb-1">每组人数</label>
            <input v-model.number="addDimForm.members_per_group" type="number" min="0" max="99" class="border border-border bg-surface text-text px-3 py-2 rounded w-full" aria-label="每组人数" />
          </div>
          <div>
            <label class="block text-sm text-text-secondary mb-1">组数</label>
            <input v-model.number="addDimForm.group_count" type="number" min="0" max="50" placeholder="自动初始化小组数" class="border border-border bg-surface text-text px-3 py-2 rounded w-full" aria-label="自动初始化小组数"/>
          </div>
        </div>
        <label class="block text-sm text-text-secondary mb-1">组长称呼</label>
        <input v-model="addDimForm.leader_title" placeholder="如：宿舍长 / 学习组长" class="border border-border bg-surface text-text px-3 py-2 rounded w-full mb-4" aria-label="如：宿舍长 / 学习组长"/>
        <div class="flex justify-end gap-2">
          <button @click="showAddDim = false" class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme cursor-pointer">取消</button>
          <button @click="submitAddDim" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme cursor-pointer">保存</button>
        </div>
      </div>
    </DialogShell>

    <!-- ============ 分组设置弹窗（只对当前分组维度生效） ============ -->
    <DialogShell :visible="showSettings && !!activeDim" :z-index="10003" @overlay="showSettings = false">
      <div class="bg-surface p-6 rounded-xl w-[26rem] shadow-card dialog-card border border-border">
        <h3 class="text-lg font-bold text-text mb-4">分组设置</h3>
        <p class="text-xs text-text-muted mb-4" v-if="activeDim.is_default">内置宿舍组设置：组名不可修改，按 男/女生宿舍分组</p>
        <p class="text-xs text-text-muted mb-4" v-else>设置仅对当前分组生效；「组数」增减会自动补充或删除小组。</p>

        <label class="block text-sm text-text-secondary mb-1">组名</label>
        <input v-model="settingsForm.name" :disabled="activeDim.is_default" class="border border-border bg-surface text-text px-3 py-2 rounded w-full mb-4 disabled:opacity-50 disabled:cursor-not-allowed" aria-label="组名" />

        <!-- 普通维度：组名排序（快速生成/重命名组名） -->
        <template v-if="!activeDim.is_default">
          <label class="block text-sm text-text-secondary mb-1">组名排序</label>
          <AppSelect v-model="settingsForm.name_rule" aria-label="组名排序" class="w-full" :options="[{value:'custom',label:'自定义'},{value:'cn',label:'第一组，第二组，第三组…'},{value:'num',label:'第1组，第2组，第3组…'},{value:'prefix_cn',label:'{组名} 第一组，{组名} 第二组，{组名} 第三组'},{value:'prefix_num',label:'{组名} 第1组，{组名} 第2组，{组名} 第3组'}]" />
          <p v-if="settingsForm.name_rule !== 'custom'" class="text-xs text-text-muted mb-4 mt-1">保存后按此规则自动生成/重命名现有小组组名</p>
          <div v-else class="mb-4"></div>
        </template>

        <!-- 内置宿舍组：每组人数 + 男/女生宿舍数 -->
        <template v-if="activeDim.is_default">
          <div class="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label class="block text-sm text-text-secondary mb-1">每组人数</label>
              <input v-model.number="settingsForm.members_per_group" type="number" min="0" max="99" class="border border-border bg-surface text-text px-3 py-2 rounded w-full" aria-label="每组人数" />
            </div>
            <div></div>
          </div>
          <div class="grid grid-cols-2 gap-3 mb-4">
            <div>
              <label class="block text-sm text-text-secondary mb-1">男生宿舍数</label>
              <input v-model.number="settingsForm.male_group_count" type="number" min="0" max="50" class="border border-border bg-surface text-text px-3 py-2 rounded w-full" aria-label="男生宿舍数" />
            </div>
            <div>
              <label class="block text-sm text-text-secondary mb-1">女生宿舍数</label>
              <input v-model.number="settingsForm.female_group_count" type="number" min="0" max="50" class="border border-border bg-surface text-text px-3 py-2 rounded w-full" aria-label="女生宿舍数" />
            </div>
          </div>
        </template>

        <!-- 普通维度：每组人数 + 组数 -->
        <div v-else class="grid grid-cols-2 gap-3 mb-4">
          <div>
            <label class="block text-sm text-text-secondary mb-1">每组人数</label>
            <input v-model.number="settingsForm.members_per_group" type="number" min="0" max="99" class="border border-border bg-surface text-text px-3 py-2 rounded w-full" aria-label="每组人数" />
          </div>
          <div>
            <label class="block text-sm text-text-secondary mb-1">组数</label>
            <input v-model.number="settingsForm.group_count" type="number" min="0" max="50" class="border border-border bg-surface text-text px-3 py-2 rounded w-full" aria-label="组数" />
          </div>
        </div>
        <div v-if="capacityShortage > 0" class="mb-4 text-xs text-warning">
          学生人数超过分组位置数量，将有 {{ capacityShortage }} 人不会进入分组表
        </div>

        <label class="block text-sm text-text-secondary mb-1">组长称呼</label>
        <input v-model="settingsForm.leader_title" placeholder="如：宿舍长 / 学习组长" class="border border-border bg-surface text-text px-3 py-2 rounded w-full mb-4" aria-label="如：宿舍长 / 学习组长"/>
        <div class="flex items-center justify-between gap-2">
          <button
            @click="confirmDeleteDim"
            :disabled="activeDim.is_default"
            class="bg-danger text-white px-4 py-2 rounded transition-theme cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            :title="activeDim.is_default ? '内置宿舍组不可删除' : ''"
          >删除当前分组</button>
          <div class="flex gap-2">
            <button @click="showSettings = false" class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme cursor-pointer">取消</button>
            <button @click="submitSettings" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme cursor-pointer">保存</button>
          </div>
        </div>
      </div>
    </DialogShell>

    <!-- ============ 添加小组弹窗 ============ -->
    <DialogShell :visible="showAddGroup" :z-index="10003" @overlay="showAddGroup = false">
      <div class="bg-surface p-6 rounded-xl w-96 shadow-card dialog-card border border-border">
        <div class="flex items-center justify-between gap-3 mb-4">
          <h3 class="text-lg font-bold text-text">新建小组</h3>
          <button
            type="button"
            @click="openImportFromAddGroup"
            class="bg-warning hover:bg-warning-hover text-text-inverse px-3 py-1.5 rounded text-sm flex items-center gap-1.5 transition-theme cursor-pointer"
            title="从表格批量导入"
          >
            <IconGlyph name="download" :size="14" tint="current" /> 从表格批量导入
          </button>
        </div>
        <label class="block text-sm text-text-secondary mb-1">小组名字</label>
        <input v-model="addGroupName" placeholder="如：302" class="border border-border bg-surface text-text px-3 py-2 rounded w-full mb-4" aria-label="如：302"/>
        <div class="flex justify-end gap-2">
          <button @click="showAddGroup = false" class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme cursor-pointer">取消</button>
          <button @click="submitAddGroup" class="bg-primary hover:bg-primary-hover text-text-inverse px-4 py-2 rounded transition-theme cursor-pointer">保存</button>
        </div>
      </div>
    </DialogShell>

    <!-- ============ 二次确认弹窗 ============ -->
    <DialogShell :visible="!!confirmMsg" :z-index="10004" @overlay="confirmMsg = null">
      <div class="bg-surface p-6 rounded-xl w-96 shadow-card dialog-card border border-border">
        <h3 class="text-lg font-bold text-text mb-3">确认删除</h3>
        <p class="text-text-secondary mb-4">{{ confirmMsg }}</p>
        <div class="flex justify-end gap-2">
          <button @click="confirmMsg = null" class="bg-surface-hover text-text border border-border px-4 py-2 rounded transition-theme cursor-pointer">取消</button>
          <button @click="doDelete" class="bg-danger text-white px-4 py-2 rounded transition-theme cursor-pointer">删除</button>
        </div>
      </div>
    </DialogShell>

    <!-- ============ 组名覆盖确认（复用组件 + 统一动画） ============ -->
    <ConfirmDialog
      v-if="overwriteMounted"
      :visible="overwriteVisible"
      message="检测到部分小组已有自定义组名，是否用当前「组名排序」规则覆盖这些组名？"
      :show-cancel="true"
      @confirm="onOverwriteConfirm"
      @cancel="onOverwriteCancel"
    />

    <!-- ============ 分组容量告知（容量不足时点确定先弹一次，确认后照常保存） ============ -->
    <ConfirmDialog
      v-if="capacityNoticeMounted"
      :visible="capacityNoticeVisible"
      title="分组容量不足"
      :message="capacityNoticeText"
      :show-cancel="false"
      @confirm="onCapacityNoticeConfirm"
    />

    <!-- ============ 成员姓名自动补全弹层（公共浮层组件） ============ -->
    <!-- 名册里没有的姓名不会落到「无匹配」空态：suggestedStudents 会把它变成一条「XXX 临时」候选，
         直接点它或回车即落成临时学生（后端 ensureProvisionalStudent 建档）。 -->
    <StudentCandidatePopup
      :visible="suggestState.visible"
      :anchor-el="suggestState.anchorEl"
      :items="suggestedStudents"
      :highlight-index="suggestState.index"
      :row-key-prefix="suggestState.keyword"
      :hide-when-empty="true"
      :position="{ minWidth: 160 }"
      @select="fillCandidate"
      @update:highlight-index="suggestState.index = $event"
    >
      <template #row="{ item }">
        <span class="flex-1 min-w-0 truncate">{{ item.姓名 }}</span>
        <!-- 同名学生在列表里长得一模一样，靠学号区分；没有学号就不占位 -->
        <span v-if="item.学号" class="shrink-0 text-[11px] leading-4 text-text/50">{{ item.学号 }}</span>
        <!-- 临时学生：与正式学生共用同一个 id，标出来便于直接选中已存在的人 -->
        <span v-if="item.is_provisional" class="shrink-0 text-[10px] leading-4 px-1 rounded bg-warning/15 text-warning">临时</span>
      </template>
    </StudentCandidatePopup>

    <!-- ============ 智能分组弹窗（仿座位表流水线） ============ -->
    <SmartGroupDialog
      v-if="smartGroupMounted"
      :visible="showSmartGroup"
      :students="allStudents"
      :groups="active?.groups || []"
      :leader-title="activeDim?.leader_title || '组长'"
      :per-group-limit="activeDim?.members_per_group || 0"
      :is-dormitory="!!activeDim?.is_default"
      @cancel="showSmartGroup = false"
      @confirm="handleSmartGroupResult"
      @go-students="onGoStudentsFromSmartGroup"
    />

    <!-- ============ 导出弹窗（复用 ExportExcel，选择导出的小组） ============ -->
    <ExportExcel
      v-if="exportMounted"
      :is-visible="exportVisible"
      :rows="[]"
      :fields="[]"
      :default-filename="(activeDim?.name || '分组') + '-分组表'"
      :group-source="groupExportSource"
      @update:is-visible="exportVisible = $event"
    />

    <!-- ============ 导入弹窗（小组 + 姓名 + 备注，导入到当前维度） ============ -->
    <ImportExcel
      v-if="importMounted"
      :visible="importVisible"
      :existingFields="importFields"
      :requiredFields="['小组', '姓名']"
      :templateName="'分组标准导入表'"
      :students="allStudents"
      @import-data="onImportData"
      @cancel="importVisible = false"
    />
  </div>
</template>

<script setup vapor>
import { prefetch } from '../utils/dialogPrefetch.js'
import { ref, reactive, shallowReactive, computed, onMounted, onActivated, onBeforeUnmount, nextTick, watch, defineAsyncComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { applyRowShift, clearShift, computeRowReorder } from '../composables/tableDragFx.js';
import Tabs from '../components/base/Tabs.vue';
import CustomScrollbar from '../components/base/CustomScrollbar.vue';
import StudentCandidatePopup from '../components/base/StudentCandidatePopup.vue';
import DialogShell from '../components/base/DialogShell.vue';
import AppSelect from '../components/base/AppSelect.vue';
import EmptySnapshot from '../components/base/EmptySnapshot.vue';
import { useNotification } from '../composables/useNotification';
import { useUndoShortcut } from '../composables/useUndo.js';
import { recordUndo as recordUndoSpec } from '../utils/undoRecorder.js';
import { applyRouteRowFocus, createRowFocusHost } from '../composables/useRowFocus.js';
import { useDisposables } from '../utils/disposables.js';
import { apiFetch } from '../utils/apiUrl.js';
import { studentCandidateHit } from '../utils/tableSearch.js';
import { groupSettingsIntent, takeGroupSettingsIntent } from '../utils/todoNavigation.js';

// 弹窗类组件懒加载：打开时才加载对应 chunk
const ConfirmDialog = defineAsyncComponent(() => import('../components/base/ConfirmDialog.vue'));
const loadSmartGroupDialog = () => import('../components/dialogs/SmartGroupDialog/SmartGroupDialog.vue');
const SmartGroupDialog = defineAsyncComponent(loadSmartGroupDialog);
const loadExportExcel = () => import('../components/import-export/ExportExcel/ExportExcel.vue');
const ExportExcel = defineAsyncComponent(loadExportExcel);
const loadImportExcel = () => import('../components/import-export/ImportExcel.vue');
const ImportExcel = defineAsyncComponent(loadImportExcel);

const { success, error, info } = useNotification();

// 每个小组表格的滚动容器（v-for 里动态生成的 ref），供各自的细滚动条作为 target。
// 用 shallowReactive：只让「键值变化」可触发重渲染，不代理 DOM 元素本身。
const groupScrollEls = shallowReactive({});
function setGroupScroll(id, el) {
  if (el) groupScrollEls[id] = el;
  else delete groupScrollEls[id];
}

// 内容面板（宿舍网格 / 普通维度网格共用）：作为整块区域的纵向 + 横向滚动条目标。
// 两个分支互斥、v-if 切换时 ref 会先置空再指向新元素，所以用函数式 ref 统一收口。
const panelScrollEl = ref(null);
function setPanelScroll(el) {
  panelScrollEl.value = el || null;
}

const api = (path, options = {}) =>
  apiFetch(`/api/group-manage${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  }).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '请求失败');
    return data;
  });

// 撤销面板直接展示 label，字段名不能是英文列名（否则出现 member_name：「张三」→「张四」）。
// label 会落进 undo_history，但只有本应用读它：旧记录保留旧文案，新记录用中文，零迁移。
const UNDO_FIELD_LABEL = Object.freeze({
  name: '名称',
  leader_title: '称呼',
  members_per_group: '每组人数',
  group_count: '小组数量',
  male_group_count: '男生组数',
  female_group_count: '女生组数',
  member_name: '成员',
  remark: '备注',
  gender: '性别',
});
function undoCellLabel(field, old, val) {
  const name = UNDO_FIELD_LABEL[field] ?? field;
  return `${name}：「${old == null ? '' : old}」→「${val == null ? '' : val}」`;
}

// 记录分组管理页的单元格撤销：key 统一为 group_manage（便于 Ctrl+Z 连续撤销跨表操作），
// table 为实际数据表名（group_members / groups / group_dimensions），需在 undo.js ALLOWED_TABLES 内。
function recordGroupUndo(table, rowId, field, old, val, refs, registeredUndoId) {
  // 原先这里绕开 API 层直接发登记请求，且把失败空吞：
  // 单元格改了却没登记成功时用户毫不知情。统一入口会给出「本次无法撤销」弱提示。
  const payload = { table, rowId, field, oldValue: old, newValue: val };
  // oldRef/newRef：改名前后各自绑定的 student_id。执行撤销时直接写回，不再按姓名猜。
  if (refs && refs.oldRef !== undefined) payload.oldRef = refs.oldRef;
  if (refs && refs.newRef !== undefined) payload.newRef = refs.newRef;
  return recordUndoSpec({
    key: 'group_manage',
    type: 'cell_update',
    label: undoCellLabel(field, old, val),
    payload
  }, registeredUndoId)
}

// 当前维度全量快照（组+成员），用于结构变更撤销对比
function buildGroupSnapshot() {
  return (active.value?.groups || []).map(g => ({
    id: g.id,
    name: g.name,
    gender: g.gender == null ? null : g.gender,
    sort_order: g.sort_order,
    members: (g.members || []).map((m, i) => ({
      id: m.id, member_name: m.member_name, remark: m.remark, sort_order: i + 1
    }))
  }));
}
// 记录一次分组结构变更（增删小组/成员、成员排序、智能分组、小组数量增减等）
function recordGroupStructure(before, after, registeredUndoId) {
  if (!Array.isArray(before) || !Array.isArray(after) || JSON.stringify(before) === JSON.stringify(after)) return;
  const dimId = activeDimId.value != null ? Number(activeDimId.value) : active.value?.dimension?.id;
  if (dimId == null) return;
  return recordUndoSpec({
    key: 'group_manage',
    type: 'group_snapshot',
    label: '分组结构变更',
    payload: { dimId, oldValue: before, newValue: after }
  }, registeredUndoId)
}
useUndoShortcut('group_manage', {
  domains: ['groups'],
  onDataChanged: async () => {
    if (activeDimId.value != null) await selectDim(activeDimId.value);
    else await loadAll();
  },
  // 撤销/重做可能恢复或删掉了「当前正在看的维度」，所以不能只按旧 id 拉详情：
  // 还在就刷新它，不在了就回 bootstrap 重新选一个。
  onAfterUndo: async (label) => {
    if (activeDimId.value != null) await selectDim(activeDimId.value);
    else await loadAll();
    success(label ? `已撤销：${label}` : '已撤销');
  },
  onAfterRedo: async (label) => {
    if (activeDimId.value != null) await selectDim(activeDimId.value);
    else await loadAll();
    success(label ? `已重做：${label}` : '已重做');
  }
});

const loading = ref(false);
const dimensions = ref([]);
const activeDimId = ref(null);
const active = ref(null);

const showAddDim = ref(false);
const addDimForm = reactive({ name: '', leader_title: '', members_per_group: 0, group_count: 0, name_rule: 'custom' });
const showSettings = ref(false);
const settingsForm = reactive({ name: '', leader_title: '', members_per_group: 0, group_count: 0, male_group_count: 0, female_group_count: 0, name_rule: 'custom' });
const showAddGroup = ref(false);
const addGroupName = ref('');

// ============ 组名排序：生成规则 ============
const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];
function cnNum(n) { return CN_NUM[n - 1] || String(n); }
// rule: custom | cn | num | prefix_cn | prefix_num；prefix 为维度名（{组名}）
function buildGroupNames(rule, prefix, count) {
  if (!rule || rule === 'custom' || !count) return null;
  const withPrefix = rule === 'prefix_cn' || rule === 'prefix_num';
  const chinese = rule === 'cn' || rule === 'prefix_cn';
  const names = [];
  for (let i = 1; i <= count; i++) {
    const body = chinese ? `第${cnNum(i)}组` : `第${i}组`;
    names.push(withPrefix ? `${prefix} ${body}` : body);
  }
  return names;
}
async function applyGroupNames(groups, names) {
  if (!names || !groups) return;
  // 一次批量端点写完（P3-12）：只发改过名的，保持「无变化跳过」；
  // 后端整批一个事务，不会留下改了一半的组名。
  const items = [];
  groups.forEach((g, i) => {
    if (i >= names.length) return;
    if (String(g.name || '') === names[i]) return;
    items.push({ id: g.id, name: names[i] });
  });
  if (!items.length) return;
  await api('/groups/rename-batch', { method: 'PUT', body: JSON.stringify({ items }) });
}

// ============ 组名覆盖确认 ============
// overwriteMounted 保活：组件首次打开后保持挂载，关闭只降 overwriteVisible，
// 从而让内部 <Transition> 能播放关闭的缩小淡出动画（懒加载不砍动画）
const overwriteMounted = ref(false);
const overwriteVisible = ref(false);
const overwriteInfo = ref(null);

function onOverwriteConfirm() {
  overwriteVisible.value = false;
  const infoObj = overwriteInfo.value;
  overwriteInfo.value = null;
  if (infoObj) saveWithCapacityNotice(() => doSaveSettings(infoObj.form, infoObj.names));
}
function onOverwriteCancel() {
  overwriteVisible.value = false;
  overwriteInfo.value = null;
}

// 容量不足：行内即时提示 + 点确定时弹一次告知框，确认后照常保存（不拦设置）。
// 智能分组会按每组上限截断，多的人不进组。
const capacityShortage = computed(() => {
  const perGroup = Math.min(99, Number(settingsForm.members_per_group) || 0);
  return Math.max(0, allStudents.value.length - perGroup * (Number(settingsForm.group_count) || 0));
});
const capacityNoticeMounted = ref(false);
const capacityNoticeVisible = ref(false);
const capacityNoticeText = computed(() =>
  `学生人数超过分组位置数量，将有 ${capacityShortage.value} 人不会进入分组表。可继续保存，再到设置里增加组数或每组人数。`
);
// 待确认的保存载荷：容量不足时先攒着，确认后照常落库（取消只关提示，不改任何设置）
let pendingCapacitySave = null;
function onCapacityNoticeConfirm() {
  capacityNoticeVisible.value = false;
  const job = pendingCapacitySave;
  pendingCapacitySave = null;
  if (job) job();
}

// ============ 成员姓名自动补全 ============
const allStudents = ref([]);
async function fetchStudents() {
  try {
    const res = await apiFetch('/api/students');
    const data = await res.json();
    // 只接受数组或 {data:数组}：异常形状（如缓存旧密文解出来的 {d}）不覆盖现有名册
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.data) ? data.data : null);
    if (!list) { console.error('[students] 响应形状异常', data); return; }
    allStudents.value = list;
  } catch (e) { /* best-effort: 学生列表不可用时不阻塞分组功能 */ }
}
// 定位交给公共浮层组件；anchorEl 是响应式 ref 字段，组件 watch 它量视口坐标。
const suggestState = reactive({ visible: false, member: null, anchorEl: null, index: 0, keyword: '' });
// 资源登记表：防抖与动画收尾定时器都登记在这里，页面卸载时统一清掉
const disposables = useDisposables();
// 候选框防抖（可替换）：连着击键时自动改期
const scheduleSuggest = disposables.defer();
const MAX_SUGGEST = 50;
const suggestedStudents = computed(() => {
  const raw = (suggestState.keyword || '').trim();
  const list = allStudents.value;
  if (!raw) return list.slice(0, MAX_SUGGEST);
  // 与其它五处学生候选下拉同一口径（studentCandidateHit：归一化子串 + 全拼/首字母），
  // 这里过去只做 normSearchText().includes，输入 zs 搜不到张三（V9-I-12 / C-009）。
  const matched = [];
  for (let i = 0; i < list.length && matched.length < MAX_SUGGEST; i++) {
    const s = list[i];
    if (studentCandidateHit(s.姓名, raw)) matched.push(s);
  }
  // 名册里没有这个人：把输入的名字本身变成一条「临时」候选（id 用固定哨兵，不与真实学生冲突）。
  // 这样它就和普通候选一样可点选、可回车选中，落库时后端 ensureProvisionalStudent 会建临时学生 ——
  // 不需要单独提示「无匹配」，也不需要用户再点一下别处。
  if (matched.length === 0) {
    return [{ id: '__provisional__', 姓名: raw, is_provisional: true }];
  }
  return matched;
});
function positionSuggest(el) {
  // 只记锚点：视口坐标 / 右侧左移 / 下方上翻统一由公共浮层组件处理。
  if (el) suggestState.anchorEl = el;
}
function onMemberInput(m, e) {
  const el = e.currentTarget;
  const value = e.target.value || '';
  // 手动改字 = 不再是刚才选中的那个人，把 id 丢掉，交给后端按新姓名重新认人。
  // 不丢的话「选了甲、又把名字改成乙」会存成「乙的名字 + 甲的 id」。
  m._studentId = null;
  const wasShown = suggestState.visible;
  suggestState.member = m;
  suggestState.index = 0;
  if (!wasShown) {
    // 首次打开：同步应用关键字，且只定位一次（输入框位置在打字过程中不变，无需每次读布局）
    scheduleSuggest.cancel();
    suggestState.keyword = value;
    suggestState.visible = true;
    nextTick(() => positionSuggest(el));
  } else {
    // 已打开：关键字防抖，避免每次击键全量过滤学生列表
    scheduleSuggest.cancel();
    scheduleSuggest(() => { suggestState.keyword = value; }, 120);
  }
}
// 按键时按输入框里的**当前值**重算候选，别用防抖后的 keyword：
// 打完最后一个字立刻回车时，keyword 可能还停在 120ms 前的旧值，会选中一个不相关的人。
function refreshSuggestKeyword() {
  scheduleSuggest.cancel();
  suggestState.keyword = suggestState.member ? String(suggestState.member.member_name || '') : '';
  return suggestedStudents.value;
}
function onMemberKeydown(m, e) {
  const list = refreshSuggestKeyword();
  if (e.key === 'Tab' || e.key === 'Enter') {
    if (list.length > 0) {
      e.preventDefault();
      // index 可能因列表变短而越界，夹一次
      fillCandidate(list[Math.min(suggestState.index, list.length - 1)]);
      return;
    }
    // 列表为空 = 输入框里是空名（不含空白），没东西可提交；否则按当前值重算后一定至少有一条。
    const name = String(m.member_name || '').trim();
    if (name) {
      e.preventDefault();
      closeSuggest();
      commitMember(m);
    }
    return;
  }
  if (e.key === 'ArrowDown') {
    if (list.length > 0) { e.preventDefault(); suggestState.index = (suggestState.index + 1) % list.length; }
    return;
  }
  if (e.key === 'ArrowUp') {
    if (list.length > 0) { e.preventDefault(); suggestState.index = (suggestState.index - 1 + list.length) % list.length; }
    return;
  }
  if (e.key === 'Escape') closeSuggest();
}
function fillCandidate(s) {
  const m = suggestState.member;
  if (!m) return;
  m.member_name = s.姓名 || '';
  // 从名册选的人要带上 id：同名两人只有 id 分得清（P2-1）。
  // 「XXX 临时」伪候选的 id 是哨兵字符串，不能当学生 id 传，留空让后端按姓名建档。
  m._studentId = typeof s.id === 'number' ? s.id : null;
  closeSuggest();
  commitMember(m);
}
function closeSuggest() {
  scheduleSuggest.cancel();
  suggestState.visible = false;
  suggestState.member = null;
  suggestState.keyword = '';
}

// 失焦即收尾：候选弹层收起，新行直接落库。
// 输入完直接点/切到别的框就走，不用再按一次回车 —— blur 早于/晚于 change 都无妨，commitMember 做了幂等包装。
function onMemberBlur(m) {
  closeSuggest();
  if (m.id == null && String(m.member_name || '').trim()) commitMember(m);
}

// Tabs 组件需要 label/value（value 为字符串）
const dimTabs = computed(() => dimensions.value.map(d => ({ value: String(d.id), label: d.name })));
const activeDim = computed(() => (activeDimId.value == null ? null : dimensions.value.find(d => String(d.id) === activeDimId.value) || null));
// 宿舍（内置）维度：按性别拆分为「男生宿舍 / 女生宿舍」两个分区列
const genderSections = computed(() => {
  const d = active.value;
  if (!d || !d.dimension.is_default) return [];
  return [
    { title: '男生宿舍', icon: 'male', groups: d.groups.filter(g => g.gender === 0) },
    { title: '女生宿舍', icon: 'female', groups: d.groups.filter(g => g.gender === 1) },
  ];
});

// 维度详情请求序号：快速连点 tab、或「刷新」与「切 tab」同时发生时，
// 先发出的旧请求可能后到并把新维度的表格覆盖回旧维度（B06-02）。
// selectDim 与 loadAll 的详情刷新共用同一个序号。
let dimDetailSeq = 0;

async function loadAll() {
  if (loading.value) return;
  loading.value = true;
  try {
    // 已有选中维度：只刷新当前展示的表格，不跳转到第一个 tab
    if (activeDimId.value != null) {
      const my = ++dimDetailSeq;
      const data = await api(`/${activeDimId.value}`);
      if (my !== dimDetailSeq) return;
      dimensions.value = data.dimensions || [];
      const dim = data.dimension;
      if (dim) {
        active.value = { dimension: dim, groups: data.groups };
        info(`已刷新「${dim.name}」分组数据`);
      }
      return;
    }
    const data = await api('/bootstrap');
    dimensions.value = data.dimensions || [];
    // 等待期间用户 / 跨页定位已切到指定维度：不能被 bootstrap 的默认 active 覆盖回第一个维度
    if (activeDimId.value != null) return;
    if (data.active) {
      active.value = data.active;
      activeDimId.value = String(data.active.dimension.id);
    } else {
      active.value = null;
    }
  } catch (e) {
    error(e.message);
  } finally {
    loading.value = false;
  }
}

// 保持选中并刷新维度列表与详情
async function selectDim(id) {
  const my = ++dimDetailSeq;
  activeDimId.value = String(id);
  try {
    const data = await api(`/${id}`);
    // 期间用户又切了维度（或触发了刷新）：这次响应已经过期，丢弃
    if (my !== dimDetailSeq) return false;
    dimensions.value = data.dimensions || [];
    active.value = { dimension: data.dimension, groups: data.groups };
    return true;
  } catch (e) {
    if (my !== dimDetailSeq) return false;
    error(e.message);
    return false;
  }
}

function onTab(value) {
  selectDim(value);
}

// ============ 维度 ============
function openAddDim() {
  Object.assign(addDimForm, { name: '', leader_title: '', members_per_group: 0, group_count: 0, name_rule: 'custom' });
  showAddDim.value = true;
}

async function applyAddDimNames(dimId) {
  if (addDimForm.name_rule === 'custom' || !addDimForm.group_count) return;
  // 命名前必须确认当前详情就是刚建的那个维度：selectDim 加载失败时 active 仍是旧维度，
  // 直接拿 active.groups 去改名会把新维度的名字写到旧维度上（#51）。
  const current = active.value?.dimension;
  if (!current || String(current.id) !== String(dimId)) return;
  const groups = active.value?.groups || [];
  const names = buildGroupNames(addDimForm.name_rule, addDimForm.name, groups.length);
  if (!names) return;
  await applyGroupNames(groups, names);
  await selectDim(dimId);
}

async function submitAddDim() {
  if (!addDimForm.name.trim()) return error('请输入组名');
  addDimForm.members_per_group = Math.min(99, Math.max(0, Number(addDimForm.members_per_group) || 0));
  addDimForm.group_count = Math.min(50, Math.max(0, Number(addDimForm.group_count) || 0));
  try {
    const data = await api('/dimensions', {
      method: 'POST',
      // name_rule 是纯前端命名规则（用来生成组名），后端没有这一列，别随请求体上送（X3-02）
      body: JSON.stringify({ name: addDimForm.name, leader_title: addDimForm.leader_title, members_per_group: addDimForm.members_per_group, group_count: addDimForm.group_count }),
    });
    showAddDim.value = false;
    success('添加成功');
    // 详情加载失败时 selectDim 返回 false：跳过自动命名，绝不拿旧维度的组去改名
    if (await selectDim(data.id)) await applyAddDimNames(data.id);
  } catch (e) {
    error(e.message);
  }
}

function openSettings() {
  if (!activeDim.value) return;
  Object.assign(settingsForm, {
    name: activeDim.value.name,
    leader_title: activeDim.value.leader_title,
    members_per_group: activeDim.value.members_per_group,
    group_count: activeDim.value.group_count,
    male_group_count: activeDim.value.male_group_count ?? 0,
    female_group_count: activeDim.value.female_group_count ?? 0,
    name_rule: 'custom',
  });
  showSettings.value = true;
}

// 通知中心「分组容量不足 → 去处理」：直接弹当前维度设置改组数 / 每组人数。
// 两条路径：①已在分组页点通知 → watch 捕获 intent 递增；
// ②从别页跳进来 → 挂载时 intent 已递增，onMounted 等 loadAll 完成后补弹。
// 维度数据还没到就不消费意图：否则 openSettings 会因 activeDim 为空静默 return，
// 这次点击就白点了（take 的游标只保证一次点击弹一次，不保证弹得出来）。
function openGroupSettingsFromTodo() {
  if (!activeDim.value) return
  if (!takeGroupSettingsIntent()) return
  openSettings()
}
watch(groupSettingsIntent, openGroupSettingsFromTodo)

// 保存维度设置；names 非空时在保存后按规则重命名小组
async function doSaveSettings(form, names) {
  const before = buildGroupSnapshot();
  try {
    // 维度纯字段编辑（组名 / 组长称呼）的旧值：PUT 成功后才登记撤销，
    // 否则保存失败会留下一条「撤销一个并未生效的修改」的记录（B06-04）
    const dim = active.value?.dimension;
    const oldName = dim ? dim.name : null;
    const oldLeaderTitle = dim ? dim.leader_title : null;
    // 字段级撤销随写请求一起发：后端同事务登记，响应回 undoIds（一写两登记）。
    const changedFields = []
    if (dim && String(oldName ?? '') !== String(form.name ?? '')) changedFields.push(['name', oldName ?? '', form.name ?? ''])
    if (dim && String(oldLeaderTitle ?? '') !== String(form.leader_title ?? '')) changedFields.push(['leader_title', oldLeaderTitle ?? '', form.leader_title ?? ''])
    const undoSpecs = changedFields.map(([field, old, val]) => ({
      key: 'group_manage', type: 'cell_update',
      label: undoCellLabel(field, old, val),
      payload: { table: 'group_dimensions', rowId: dim.id, field, oldValue: old, newValue: val },
      origin: undefined,
    }))
    // V9-2-5 · 899：组名自动编号（原 applyGroupNames 第二次请求）合进这次 PUT 的同一事务。
    // 后端按同样规则跳过无变化的组；group_snapshot 的 after 在改名之后同事务生成，不再漏组名。
    const groupRenames = []
    if (names?.length) {
      (active.value?.groups || []).forEach((g, i) => {
        if (i >= names.length) return
        if (String(g.name || '') === names[i]) return
        groupRenames.push({ id: g.id, name: names[i] })
      })
    }
    // 结构快照 spec 放在最后：后端 dimensionSettingsPayload 按 type 分派，用同事务读到的
    // 改名后结构作 after；前端不再写后二次 GET 登记。
    const snapIdx = undoSpecs.length
    undoSpecs.push({ key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { dimId: activeDimId.value, oldValue: before } })
    const saved = await api(`/dimensions/${activeDimId.value}`, {
      method: 'PUT',
      // name_rule 只用于前端生成组名，后端无此列（X3-02）
      body: JSON.stringify({ name: form.name, leader_title: form.leader_title, members_per_group: form.members_per_group, group_count: form.group_count, male_group_count: form.male_group_count, female_group_count: form.female_group_count, groupRenames, _undoSpecs: undoSpecs }),
    });
    changedFields.forEach(([field, old, val], i) => {
      // 一条 spec 时后端回 undoId（标量），多条回 undoIds 数组；两种都要能跳过二次 POST。
      const uid = saved && (undoSpecs.length === 1 ? saved.undoId : (saved.undoIds && saved.undoIds[i]))
      recordGroupUndo('group_dimensions', dim.id, field, old, val, undefined, uid)
    })
    showSettings.value = false;
    await selectDim(activeDimId.value);
    success('设置已保存');
    // 单条 spec 时后端回 undoId；多条（同时改了维度字段）回 undoIds 数组。
    const snapUndoId = saved && (undoSpecs.length === 1 ? saved.undoId : (saved.undoIds && saved.undoIds[snapIdx]))
    if (snapUndoId) {
      // 后端已同事务登记结构快照：传 undoId 让入口跳过二次 POST、只刷可用态。
      // payload 仅用于通过入口校验（真正内容已在后端同事务写好）。
      recordUndoSpec({ key: 'group_manage', type: 'group_snapshot', payload: { dimId: activeDimId.value, oldValue: before } }, snapUndoId)
    } else {
      recordGroupStructure(before, buildGroupSnapshot());
    }
  } catch (e) {
    error(e.message);
  }
}

// 容量不足时先弹一次告知框，确认后照常执行保存动作；容量够则直接执行。
// 不拦设置：告知框只是让老师确认「知道会有人进不了组」，点确定后一切照旧。
function saveWithCapacityNotice(save) {
  if (capacityShortage.value <= 0) { save(); return; }
  pendingCapacitySave = save;
  capacityNoticeMounted.value = true;
  capacityNoticeVisible.value = true;
}

async function submitSettings() {
  if (!activeDim.value) return;
  // 内置宿舍组：组名不可改，仅提交每组人数/男女宿舍数/组长称呼
  if (activeDim.value.is_default) {
    const saveDefault = async () => {
      settingsForm.members_per_group = Math.min(99, Math.max(0, Number(settingsForm.members_per_group) || 0));
      settingsForm.male_group_count = Math.min(50, Math.max(0, Number(settingsForm.male_group_count) || 0));
      settingsForm.female_group_count = Math.min(50, Math.max(0, Number(settingsForm.female_group_count) || 0));
      const before = buildGroupSnapshot();
      try {
        // 结构快照 spec 随写请求发，后端同事务生成 after（这里只有一次写，无额外改名）。
        const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
        const saved = await api(`/dimensions/${activeDimId.value}`, {
          method: 'PUT',
          body: JSON.stringify({
            leader_title: settingsForm.leader_title,
            members_per_group: settingsForm.members_per_group,
            male_group_count: settingsForm.male_group_count,
            female_group_count: settingsForm.female_group_count,
            _undoSpecs: [spec],
          }),
        });
        showSettings.value = false;
        await selectDim(activeDimId.value);
        success('设置已保存');
        recordGroupStructure(before, buildGroupSnapshot(), saved && saved.undoIds && saved.undoIds[0]);
      } catch (e) {
        error(e.message);
      }
    };
    saveWithCapacityNotice(saveDefault);
    return;
  }
  if (!settingsForm.name.trim()) return error('请输入组名');
  settingsForm.members_per_group = Math.min(99, Math.max(0, Number(settingsForm.members_per_group) || 0));
  settingsForm.group_count = Math.min(50, Math.max(0, Number(settingsForm.group_count) || 0));
  const groups = active.value?.groups || [];
  let names = null;
  if (settingsForm.name_rule !== 'custom' && groups.length > 0) {
    names = buildGroupNames(settingsForm.name_rule, settingsForm.name, groups.length);
    // 检测已有自定义组名（非空且与生成名不一致）→ 弹确认框决定是否覆盖
    const hasCustom = groups.some((g, i) => String(g.name || '').trim() !== '' && g.name !== names[i]);
    if (hasCustom) {
      overwriteInfo.value = { form: JSON.parse(JSON.stringify(settingsForm)), names };
      overwriteMounted.value = true;
      overwriteVisible.value = true;
      return;
    }
  }
  // 容量不足先弹告知框（saveWithCapacityNotice），确认后照常保存；不拦设置。
  saveWithCapacityNotice(() => doSaveSettings(settingsForm, names));
}

// 删除当前维度（入口在设置弹窗；内置宿舍组不可删除）
function confirmDeleteDim() {
  const d = activeDim.value;
  if (!d) return;
  if (d.is_default) return error('内置宿舍组不可删除');
  pendingDelete.value = { type: 'dimension', id: d.id };
  confirmMsg.value = `确定删除维度「${d.name}」吗？其下所有小组与成员将一并删除。`;
}

// ============ 小组 ============
function openAddGroup() {
  addGroupName.value = '';
  showAddGroup.value = true;
}

// 添加小组弹窗右上角（标题行右端）的批量导入：关掉单条新增，直接打开导入弹窗（写入当前维度）
function openImportFromAddGroup() {
  showAddGroup.value = false;
  importVisible.value = true;
}

async function submitAddGroup() {
  if (!addGroupName.value.trim()) return error('请输入小组名字');
  const before = buildGroupSnapshot();
  try {
    const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
    const saved = await api(`/dimensions/${activeDimId.value}/groups`, {
      method: 'POST',
      body: JSON.stringify({ name: addGroupName.value, _undoSpec: spec }),
    });
    showAddGroup.value = false;
    success('添加成功');
    await selectDim(activeDimId.value);
    recordGroupStructure(before, buildGroupSnapshot(), saved && saved.undoId);
  } catch (e) {
    error(e.message);
  }
}

async function renameGroup(g) {
  if (!g.name.trim()) return error('小组名字不能为空');
  const oldName = g._undoName !== undefined ? g._undoName : g.name;
  const newName = g.name;
  if (String(oldName ?? '') === String(newName ?? '')) { g._undoName = undefined; return; }
  try {
    // 撤销登记随写请求一起发：后端同事务登记，响应带 undoId 就不再二次 POST。
    const spec = { key: 'group_manage', type: 'cell_update', label: `name：「${oldName ?? ''}」→「${newName}」`, payload: { table: 'groups', rowId: g.id, field: 'name', oldValue: oldName ?? '', newValue: newName } }
    const res = await api(`/groups/${g.id}`, { method: 'PUT', body: JSON.stringify({ name: newName, _undoSpec: spec }) });
    // 失败时不留无效撤销记录，并把界面恢复成旧名字（B06-04）
    recordGroupUndo('groups', g.id, 'name', oldName ?? '', newName, undefined, res && res.undoId);
    g._undoName = undefined;
  } catch (e) {
    g.name = oldName;
    error(e.message);
  }
}

function confirmDeleteGroup(g) {
  pendingDelete.value = { type: 'group', id: g.id };
  confirmMsg.value = `确定删除小组「${g.name}」吗？其成员将一并删除。`;
}

// ============ 成员 ============
// 进入行内编辑：快照当前值，供撤销对比（仅记录一次，避免连续 @input 覆盖）
function captureMemberOld(m) {
  if (m._undoName === undefined) {
    m._undoName = m.member_name;
    // 连「这一行当时绑的是哪个学生」一起快照：撤销改名要按 ID 恢复引用，
    // 只回写姓名会让后端按姓名重新认人，同名时歧义成 null（v7 §5-4 / #57）
    m._undoStudentId = m.student_id == null ? null : Number(m.student_id);
  }
  if (m._undoRemark === undefined) m._undoRemark = m.remark;
}
function captureGroupOld(g) {
  if (g._undoName === undefined) g._undoName = g.name;
}

// ============ 成员行增删动画 ============
// 表格行做不了高度过渡（tr 的高度由内容撑，改 height 收不到 0），所以换一种：
// 记录增删前每行的位置（按 data-mkey），变化后让**其余行平滑滑到新位置**，新行淡入。
// 这样删除一行时下面的行是「升上来」而不是「瞬间跳上来」。
const MEMBER_EASE = 'cubic-bezier(0.22, 0.61, 0.36, 1)'

function captureMemberRows() {
  const map = new Map()
  for (const tr of document.querySelectorAll('tr[data-mkey]')) {
    map.set(tr.dataset.mkey, Math.round(tr.getBoundingClientRect().top))
  }
  return map
}

function playMemberFlip(prev) {
  if (!prev) return
  for (const tr of document.querySelectorAll('tr[data-mkey]')) {
    const oldTop = prev.get(tr.dataset.mkey)
    // 新增的行：淡入 + 轻微下滑
    if (oldTop == null) {
      tr.style.opacity = '0'
      tr.style.transform = 'translateY(-6px)'
      void tr.offsetHeight
      tr.style.transition = `opacity 180ms ease, transform 180ms ${MEMBER_EASE}`
      tr.style.opacity = '1'
      tr.style.transform = ''
      disposables.timeout(() => { tr.style.transition = ''; tr.style.opacity = ''; tr.style.transform = '' }, 240)
      continue
    }
    const dy = oldTop - Math.round(tr.getBoundingClientRect().top)
    if (!dy) continue
    tr.style.transition = 'none'
    tr.style.transform = `translateY(${dy}px)`
    void tr.offsetHeight // 提交起点，否则「设/清 transform」会被合并成一次，动画不播
    tr.style.transition = `transform 180ms ${MEMBER_EASE}`
    tr.style.transform = ''
    disposables.timeout(() => { tr.style.transition = ''; tr.style.transform = '' }, 240)
  }
}

function addMember(g) {
  const limit = activeDim.value && activeDim.value.members_per_group;
  if (limit > 0 && g.members.length >= limit) {
    info(`该组人数已达上限 ${limit} 人，无法继续添加`);
    return;
  }
  const m = { _local: Date.now() + Math.random(), _groupId: g.id, member_name: '', remark: '' };
  const prev = captureMemberRows();
  g.members.push(m);
  nextTick(() => {
    playMemberFlip(prev);
    focusMemberInput(m);
  });
}

// 新增成员后把焦点落到这一行的姓名框（点「＋」即可直接打字）。
// 不依赖 memberInputs 这个函数 ref 登记的 Map：那是副产物，某次渲染没赶上就会静默取空，
// 表现为「点了＋没反应」。这里按行标识直接查 DOM —— 和 FLIP 用的是同一个 data-mkey。
function focusMemberInput(m) {
  const key = m._local ? `l_${m._local}` : m.id;
  const tr = document.querySelector(`tr[data-mkey="${key}"]`);
  const el = (tr && tr.querySelector('input')) || memberInputs.get(m) || null;
  if (!el) return;
  // preventScroll：表格限高 260px 会自己滚，交给下面统一处理，
  // 否则浏览器可能先把外层页面/卡片也滚一下，看起来像页面在跳。
  el.focus({ preventScroll: true });
  // 校正目标是整行而不是输入框：只保证输入框可见时，行底边框会被裁掉一截，看起来像切了一半
  const row = tr || el;
  row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // scrollIntoView 的 nearest 会残留几像素（表格行高 + 容器 border 的换算差），新行底边仍被裁一条。
  // 且新增行的插入会让容器 scrollHeight 在之后才定型，此刻测到的可滚上限偏小 —— 所以同步补一次，
  // 下一帧再补一次（那时布局已稳定，才有正确的 scrollHeight）。第二次通常无操作，幂等。
  nudgeIntoView(row);
  requestAnimationFrame(() => { if (row.isConnected) nudgeIntoView(row); });
}

// 按最近的可滚祖先把元素完整推入视区
function nudgeIntoView(el) {
  const scroller = findScrollParent(el);
  if (!scroller) return;
  const er = el.getBoundingClientRect();
  const sr = scroller.getBoundingClientRect();
  if (er.bottom > sr.bottom) scroller.scrollTop += er.bottom - sr.bottom;
  else if (er.top < sr.top) scroller.scrollTop -= sr.top - er.top;
}

// 就近找第一个「确实能滚」的祖先（表格的 overflow-y-auto 容器）
function findScrollParent(el) {
  let p = el.parentElement;
  while (p && p !== document.body) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight - p.clientHeight > 1) return p;
    p = p.parentElement;
  }
  return null;
}

// ============ 成员拖拽排序 / 跨组移动 ============
const memberInputs = new Map();
// 非响应式：dragover 高频写入，若为响应式会触发整块分组卡片重渲染，故用普通对象
const dragState = { fromMemberId: null, fromGid: null, overGid: null, overIndex: null, pos: 'at' };
// 拖拽落点高亮：命令式增删 class，避免 dropRowClass 进入模板响应式依赖
let _hlRow = null;
let _hlPos = '';
function setDropHighlight(row, pos) {
  if (row === _hlRow && (row ? pos : '') === _hlPos) return;
  if (_hlRow) _hlRow.classList.remove('drop-line', 'drop-before', 'drop-after', 'drop-at');
  _hlRow = row || null;
  _hlPos = row ? pos : '';
  if (_hlRow) {
    _hlRow.classList.add('drop-line');
    _hlRow.classList.add(pos === 'before' ? 'drop-before' : (pos === 'after' ? 'drop-after' : 'drop-at'));
  }
}

function setMemberInput(m, el) {
  if (el) memberInputs.set(m, el);
  else memberInputs.delete(m);
}

// ============ 成员指针拖拽（对标 GridView 的行拖拽） ============
// 不用原生 HTML5 拖拽：drag 会话期间 Chromium 不推进 CSS transition，中间行只能瞬间跳过去；
// 默认拖动快照也只有被拖的那个元素，做不出整行虚影。这里改成 mousedown + rAF 节流：
// 跟手虚影（克隆整行）+ 同组内相邻行实时让位 + 落点高亮线（沿用原来的 setDropHighlight）。
let _memDrag = null;

function findGroupById(gid) {
  // 注意：dataset 读出来一定是字符串，而 g.id 可能是数字，这里统一按字符串比
  return (active.value?.groups || []).find((x) => String(x.id) === String(gid)) || null;
}

// 跟手虚影：把这一行克隆进独立 table，宽度按原件实测固定，否则表格重算列宽会变形
function createMemberGhost(tr, rect) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:fixed;left:0;top:0;z-index:100000;pointer-events:none;opacity:.92;'
    + 'will-change:transform;contain:layout paint;box-shadow:0 8px 22px rgba(0,0,0,0.18);border-radius:8px;overflow:hidden;';
  const t = document.createElement('table');
  t.style.cssText = 'border-collapse:collapse;table-layout:fixed;background:var(--color-surface);'
    + 'width:' + rect.width + 'px;';
  const tb = document.createElement('tbody');
  const clone = tr.cloneNode(true);
  clone.classList.remove('mem-dragging');
  clone.style.transition = 'none';
  tb.appendChild(clone);
  t.appendChild(tb);
  wrap.appendChild(t);
  document.body.appendChild(wrap);
  return wrap;
}

function clearRowShift() {
  if (!_memDrag) return;
  if (_memDrag.list) clearShift(_memDrag.list);
  clearMemberNumFx();
  // 复位：让位被清掉后，下一次进入同组必须重新算一遍，否则 draggedTo 还是旧值会跳过
  _memDrag.draggedTo = -1;
}

// ============ 让位期间的行号改写（与行状表序号 / 座位表「第N行」同一条逻辑） ============
// 行号是**位置型**的：第 1 格永远显示组长称谓、第 n 格显示 n。让位只平移整行、不改文字，
// 于是拖到哪儿都会出现「两格同一个号」；松手后才按新位置重排，正是「拖动时不刷新数字」。
// 走 shallowReactive 映射而不是直接改 DOM：拖动中让位/高亮会触发重渲染，改 DOM 会被冲掉。
const memberNumFx = shallowReactive({});
function memberSlotLabel(i) {
  return i === 0 ? (active.value?.dimension?.leader_title || '舍长') : i + 1;
}
function memberNumText(g, i) {
  const v = memberNumFx[g.id + ':' + i];
  return v != null ? v : memberSlotLabel(i);
}
function clearMemberNumFx() {
  for (const k of Object.keys(memberNumFx)) delete memberNumFx[k];
}
// 按让位几何 seq 反推「每一格现在该显示第几」；源行原件留在原格，它显示的本来就是这一格的文字
function applyMemberNumFx() {
  const d = _memDrag;
  if (!d) return;
  const from = d.fromIdx;
  const to = dragState.overIndex;
  clearMemberNumFx();
  if (from == null || to == null || from === to || !d.geom) { updateMemberGhostNum(); return; }
  const seq = (computeRowReorder(d.geom, from, to).seq) || [];
  const lo = Math.min(from, to);
  for (let k = 0; k < seq.length; k++) {
    const idx = seq[k];
    if (idx === from) continue;
    memberNumFx[d.fromGid + ':' + idx] = memberSlotLabel(lo + k);
  }
  updateMemberGhostNum();
}
// 跟手虚影上的号也要跟着走（虚影是源行的克隆，不刷就永远顶着源行号，和落点那一格对不上）
function updateMemberGhostNum() {
  const d = _memDrag;
  const to = dragState.overIndex;
  if (!d || !d.ghost || to == null) return;
  const el = d.ghost.querySelector('.grp-member-num');
  if (!el) return;
  const leader = to === 0;
  const t = String(memberSlotLabel(to));
  if (el.textContent !== t) el.textContent = t;
  // 落到组长格/普通格，样式也要跟着换（组长格是强调色 + 不换行）
  el.className = 'grp-member-num ' + (leader ? 'text-info font-medium whitespace-nowrap' : 'text-text-muted tabular-nums');
}

function onMemberHandleDown(e, g, m, index) {
  if (e.button !== 0) return;
  const tr = e.currentTarget && e.currentTarget.closest ? e.currentTarget.closest('tr') : null;
  if (!tr) return;
  e.preventDefault();
  clearDrag();
  if (_memDrag) return;
  const rect = tr.getBoundingClientRect();
  const tb = tr.parentElement;
  const rows = Array.from(tb.querySelectorAll('tr[data-mkey]'));
  const geom = rows.map((r) => { const b = r.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; });
  // 成员表是 max-h-[260px] 可滚的：滚动后所有行的视口坐标整体位移。
  // 落点判定现在完全依赖 geom，所以滚动时必须把这个缓存同步平移（绝不重新测量 —— 那时行带着让位位移，
  // 量到的是视觉位置，会把基准污染成错的值）。
  const scroller = tb.parentElement ? tb.parentElement.parentElement : null;
  let lastScrollTop = scroller ? scroller.scrollTop : 0;
  const total = geom.reduce((s, r) => s + (r.bottom - r.top), 0);
  _memDrag = {
    fromGid: g.id,
    fromIdx: index,
    fromEl: tr,
    list: tb,
    rows,
    geom,
    avgH: rows.length ? Math.round(total / rows.length) : 0,
    ghost: createMemberGhost(tr, rect),
    grab: { x: e.clientX - rect.left, y: e.clientY - rect.top },
    draggedTo: index,
    rowAt: index, // 当前目标行（缓冲判定的基准），初始为源行
    raf: 0,
    ev: null,
  };
  _memDrag.ghost.style.transform = 'translate(' + rect.left + 'px, ' + rect.top + 'px)';
  tr.classList.add('mem-dragging');
  dragState.fromMemberId = m.id;
  dragState.fromGid = g.id;

  const move = (ev) => {
    if (!_memDrag) return;
    _memDrag.ev = ev;
    if (_memDrag.raf) return;
    _memDrag.raf = requestAnimationFrame(() => { if (_memDrag) { _memDrag.raf = 0; applyMemberMove(); } });
  };
  const up = () => finishMemberDrag();
  _memDrag.move = move;
  _memDrag.up = up;
  window.addEventListener('mousemove', move, { passive: true });
  window.addEventListener('mouseup', up, { passive: true });
  if (scroller) {
    const syncScroll = () => {
      if (!_memDrag || _memDrag.geom !== geom) return;
      const dy = scroller.scrollTop - lastScrollTop;
      if (!dy) return;
      lastScrollTop = scroller.scrollTop;
      for (const gg of geom) if (gg) { gg.top -= dy; gg.bottom -= dy; }
    };
    _memDrag.scroller = scroller;
    _memDrag.onScrollSync = syncScroll;
    scroller.addEventListener('scroll', syncScroll, { passive: true });
  }
}

// 从命中元素反查它属于哪个组的 tbody。
// 只有「直接命中 tbody 内的元素」这一条路是不够的：让位会把某行整体挪走，
// 鼠标所在位置会露出表格空白，elementFromPoint 命中到的是 <table>（甚至 <thead>），
// 而 <table>.closest('tbody') 是 null —— 于是被判成「没落在任何组里」，
// 让位被 clearRowShift 清掉；下一帧行弹回原位又重新命中，隔帧来回闪。
// 所以命中不到 tbody 时，按表格退一步找它的 tbody。
function resolveMemberBody(under) {
  if (!under || !under.closest) return null;
  const direct = under.closest('tbody[data-gid]');
  if (direct) return direct;
  const tbl = under.closest('table');
  return tbl ? tbl.querySelector('tbody[data-gid]') : null;
}

// 鼠标纵坐标 → 目标行索引。做法与 GridView.resolveRowIndexAt 完全一致：
// 落在某行内就是那一行（行内上下移动不切换），只在行与行的缝隙/容器空白处才取最近的一行。
// 之前用的是「上半插到之前 / 下半插到之后」的半行粒度，每行内部多出一条切换边界 ——
// 鼠标在行内轻微晃动就会在两个插入位之间反复翻，那一行于是纠结要不要让位。
// 整行粒度下，落点 = 鼠标所在行，落库 targetIndex 也直接取这个索引（后端 splice 语义一致）。
// 与目标行之间留 5px 缓冲：鼠标要真正离开当前行 5px 以上才换目标行。
// 行与行的交界是一条零宽的线，鼠标贴着它上下晃几个像素时若不缓冲，
// 目标行会一直 2↔3 翻，那一行就跟着让位/复位 —— 这是"纠结"的最后一段。
const ROW_DEAD = 5;
function memberRowAt(y) {
  const gs = _memDrag && _memDrag.geom;
  if (!gs || !gs.length) return null;
  const cur = _memDrag.rowAt;
  let best = null;
  let min = Infinity;
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i];
    if (!g) continue;
    if (y >= g.top && y <= g.bottom) { best = i; break; }
    const d = Math.min(Math.abs(y - g.top), Math.abs(y - g.bottom));
    if (d < min) { min = d; best = i; }
  }
  if (best === null) return null;
  if (cur !== null && cur !== undefined && cur !== best && gs[cur]) {
    const g = gs[cur];
    const away = y < g.top ? g.top - y : (y > g.bottom ? y - g.bottom : 0);
    if (away < ROW_DEAD) return cur;
  }
  return best;
}

// 把落点定到某一侧（末尾 / 开头）：同组时同步让位，跨组只换高亮
function dropAtEdge(listEls, target, cgid, same) {
  const d = _memDrag;
  if (!d || !listEls || !listEls.length || target == null || target < 0) return;
  dragState.overGid = cgid;
  dragState.overIndex = target;
  dragState.pos = 'at';
  setDropHighlight(listEls[target], 'at');
  if (same) {
    if (d.draggedTo !== target) {
      d.draggedTo = target;
      applyRowShift(d.rows, d.fromIdx, target, d.geom, d.avgH);
      applyMemberNumFx();
    }
  } else {
    clearRowShift();
  }
}

function applyMemberMove() {
  const d = _memDrag;
  if (!d || !d.ev) return;
  const ev = d.ev;
  d.ghost.style.transform = 'translate(' + (ev.clientX - d.grab.x) + 'px, ' + (ev.clientY - d.grab.y) + 'px)';
  // 虚影是 pointer-events:none，这里拿到的是它下面的真实元素
  const under = document.elementFromPoint(ev.clientX, ev.clientY);
  const bodyEl = resolveMemberBody(under);
  if (!bodyEl) {
    // 不在任何表格上：可能拖到了组卡片里「表格之外」的地方（标题栏 / 表格下方留白）。
    // 这时按「落到该组的末尾或开头」处理，而不是直接取消落点 ——
    // 取消落点会让 dragState 停在上一次的值，松手常常变成插到最前面，用户看到的就是"让第一行"。
    const cardEl = under && under.closest ? under.closest('[data-row-id]') : null;
    if (cardEl) {
      const cgid = cardEl.dataset.rowId;
      const same = String(cgid) === String(d.fromGid);
      const list = same ? d.rows : Array.from(cardEl.querySelectorAll('tr[data-mkey]'));
      if (list && list.length) {
        const tbl = cardEl.querySelector('table');
        const tb = tbl ? tbl.getBoundingClientRect() : null;
        dropAtEdge(list, !tb || ev.clientY > tb.bottom ? list.length - 1 : 0, cgid, same);
        return;
      }
    }
    // 已拖出卡片、但还在这张表格的正下方（同列空白）：也算「放到本组末尾」
    const srcTbl = d.list && d.list.closest ? d.list.closest('table') : null;
    const sr = srcTbl ? srcTbl.getBoundingClientRect() : null;
    if (sr && d.rows && d.rows.length && ev.clientX >= sr.left && ev.clientX <= sr.right && ev.clientY > sr.bottom) {
      dropAtEdge(d.rows, d.rows.length - 1, d.fromGid, true);
      return;
    }
    clearRowShift(); setDropHighlight(null, 'at'); return;
  }
  const gid = bodyEl.dataset.gid;

  if (String(gid) === String(d.fromGid)) {
    // 同组：只用缓存的布局几何算插入位，**完全不看命中了哪一行**。
    // 让位会把相邻行挪到鼠标底下，命中结果每帧都在换行，
    // 「该不该让位」跟着反复翻转 —— 看到的就是某一行在纠结要不要让位。
    const to = memberRowAt(ev.clientY);
    if (to === null) { clearRowShift(); setDropHighlight(null, 'at'); return; }
    d.rowAt = to;
    dragState.overGid = gid;
    dragState.overIndex = to;
    dragState.pos = 'at';
    setDropHighlight(d.rows[to], 'at');
    if (to !== d.draggedTo) {
      d.draggedTo = to;
      applyRowShift(d.rows, d.fromIdx, to, d.geom, d.avgH);
      applyMemberNumFx();
    }
    return;
  }

  // 以下都是跨组：源组的让位已清空，目标组的行没有 transform，rect 就是布局位置
  const rowEl = under.closest('tr[data-mkey]');
  if (rowEl) {
    dragState.overGid = gid;
    dragState.overIndex = Number(rowEl.dataset.index);
    dragState.pos = 'at';
    setDropHighlight(rowEl, 'at');
    clearRowShift();
    return;
  }
  // 落在目标组的空白处：追加到末尾
  const g = findGroupById(gid);
  if (!g || !g.members.length) { clearRowShift(); setDropHighlight(null, 'after'); return; }
  dragState.overGid = gid;
  dragState.overIndex = g.members.length;
  dragState.pos = 'at';
  setDropHighlight(null, 'at');
  clearRowShift();
}

// 松手后虚影要飞向的位置：目标行的「布局位置」（不含让位位移）。
// 同组用按下时缓存的 geom（已按滚动补偿，不受 transform 影响）；
// 跨组的目标行本来就没有 transform，直接用 rect。
function ghostFlyTarget(d) {
  const idx = dragState.overIndex;
  if (idx == null || idx < 0) return null;
  const same = String(dragState.overGid) === String(d.fromGid);
  let el = same && d.rows ? d.rows[idx] : null;
  if (!el) {
    const body = document.querySelector('tbody[data-gid="' + dragState.overGid + '"]');
    el = body ? body.querySelectorAll('tr[data-mkey]')[idx] : null;
  }
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const g = same && d.geom ? d.geom[idx] : null;
  return { left: Math.round(r.left), top: Math.round(g ? g.top : r.top) };
}

// 组件卸载（路由切换/切班重建）时若拖拽仍在进行：finishMemberDrag 不会再被调用，
// 监听器、虚影节点与 rAF 都会残留（F06-04）。这里只回收资源，不提交移动。
function disposeMemberDrag() {
  const d = _memDrag;
  if (!d) return;
  window.removeEventListener('mousemove', d.move);
  window.removeEventListener('mouseup', d.up);
  if (d.scroller && d.onScrollSync) d.scroller.removeEventListener('scroll', d.onScrollSync);
  if (d.raf) { cancelAnimationFrame(d.raf); d.raf = 0 }
  if (d.ghost) d.ghost.remove();
  if (d.fromEl) { try { d.fromEl.classList.remove('mem-dragging') } catch (_) { /* best-effort: 已脱离文档 */ } }
  if (d.list) { try { clearShift(d.list) } catch (_) { /* best-effort: 已脱离文档 */ } }
  _memDrag = null;
}
onBeforeUnmount(disposeMemberDrag);

function finishMemberDrag() {
  const d = _memDrag;
  if (!d) return;
  window.removeEventListener('mousemove', d.move);
  window.removeEventListener('mouseup', d.up);
  if (d.scroller && d.onScrollSync) d.scroller.removeEventListener('scroll', d.onScrollSync);
  if (d.raf) { cancelAnimationFrame(d.raf); d.raf = 0 }
  // 落点快照：回弹动画期间可能又按下一次拖动，dragState 会被覆盖，提交时要用松手那一刻的值
  const snap = { ...dragState };
  const done = () => {
    Object.assign(dragState, snap);
    if (d.fromEl) d.fromEl.classList.remove('mem-dragging');
    clearShift(d.list);
    setDropHighlight(null, 'at');
    commitMemberMove();
  };

  const target = ghostFlyTarget(d);
  if (!d.ghost || !target) {
    if (d.ghost) d.ghost.remove();
    _memDrag = null;
    done();
    return;
  }

  // 回弹：虚影从松手位置沿 XY 滑到目标行，**不淡出** —— 落点就是最终位置，让它停在那儿。
  // 到位后再提交（重排后源行正好出现在同一位置），最后才移除虚影，
  // 这样中间不会出现「虚影先消失、行后出现」的空档，观感是"放进去就变成真的行"。
  const ghost = d.ghost;
  ghost.style.transition = 'transform 200ms cubic-bezier(0.22, 0.61, 0.36, 1)';
  ghost.style.transform = 'translate(' + target.left + 'px, ' + target.top + 'px)';
  _memDrag = null;
  // 收尾定时器登记到资源表：页面卸载后不再动已销毁的行元素
  disposables.timeout(() => {
    // 先摘掉源行的「被拿起」半透明，否则重排时元素被移动、类还留在上面
    if (d.fromEl) d.fromEl.classList.remove('mem-dragging');
    Promise.resolve(commitMemberMove(snap)).finally(() => {
      ghost.remove();
      clearShift(d.list);
      setDropHighlight(null, 'at');
    });
  }, 200);
}

// 落库：沿用原 onMemberDrop 的判定（上限校验 / before-after 换算），只是触发源换成了 mouseup
function commitMemberMove(override) {
  const src = override || dragState;
  const mid = src.fromMemberId;
  const gid = src.overGid;
  const idx = src.overIndex;
  const pos = src.pos;
  const fromGid = src.fromGid;
  clearDrag();
  if (mid == null || gid == null) return Promise.resolve(false);
  const g = findGroupById(gid);
  if (!g) return Promise.resolve(false);
  const limit = activeDim.value?.members_per_group || 0;
  // 同组=只调顺序，不占名额：容量校验只该拦「跨组移入」。
  // **必须 String 比**：fromGid 来自接口 JSON（数字），gid 来自 dataset（字符串），
  // 用 `!==` 永远判成「跨组」——组一满就弹「人数已达上限，无法移入」并直接 return，
  // 表现就是「拖动后顺序不保存」（用户实测；本文件其它几处（findGroupById / ghostFlyTarget /
  // applyMemberMove）早就统一按 String 比，只有这里漏了）。
  if (String(fromGid) !== String(gid) && limit > 0 && g.members.length >= limit) {
    info('该组人数已达上限 ' + limit + ' 人，无法移入');
    return Promise.resolve(false);
  }
  // pos==='at'：鼠标落在哪一行，就移到那一行的位置（与后端 splice(idx,0,id) 语义一致）
  const targetIndex = idx == null ? g.members.length : (pos === 'at' ? idx : (pos === 'before' ? idx : idx + 1));
  return moveMember(mid, gid, targetIndex);
}

function clearDrag() {
  clearMemberNumFx();
  dragState.fromMemberId = null;
  dragState.fromGid = null;
  dragState.overGid = null;
  dragState.overIndex = null;
  dragState.pos = 'after';
  setDropHighlight(null, 'after');
}

async function moveMember(memberId, targetGroupId, targetIndex) {
  const before = buildGroupSnapshot();
  try {
    const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
    const data = await api('/group-members/move', {
      method: 'POST',
      body: JSON.stringify({ memberId, targetGroupId, targetIndex, _undoSpec: spec }),
    });
    dimensions.value = data.dimensions || [];
    if (data.dimension) active.value = { dimension: data.dimension, groups: data.groups };
    recordGroupStructure(before, buildGroupSnapshot(), data && data.undoId);
  } catch (e) {
    error(e.message);
  }
}

// 失焦提交：新成员则创建，已存在成员则更新；空名不落库（删除本地占位行）
// 同一个成员可能被两条路径同时提交（change 与 blur），幂等包一层，避免重复 POST 建出两行
const committingMembers = new WeakSet();
function commitMember(m) {
  if (committingMembers.has(m)) return Promise.resolve();
  committingMembers.add(m);
  return doCommitMember(m).finally(() => committingMembers.delete(m));
}
async function doCommitMember(m) {
  if (m.id == null) {
    if (!m.member_name.trim()) {
      return;
    }
    const before = buildGroupSnapshot();
    try {
      const body = { member_name: m.member_name, remark: m.remark };
      if (m._studentId != null) body.student_id = m._studentId;
      const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
      const data = await api(`/groups/${m._groupId}/members`, {
        method: 'POST',
        body: JSON.stringify({ ...body, _undoSpec: spec }),
      });
      m.id = data.id;
      m._studentId = null;
      // 这里不再 selectDim 整表刷新：它会把 groups 整体替换、所有成员行 DOM 重建，
      // 用户刚点进的下一个输入框会立刻失焦 —— 连续录入变成「每输一个都要重新点一次」。
      // 新行就地「转正」即可，数据与后端一致：姓名/备注是本地值，sort_order 后端取 max+1（末尾），
      // 前端 push 也在末尾。_local 保留不动，让 v-for 的 key 稳定、这一行自己也不重建。
      recordGroupStructure(before, buildGroupSnapshot(), data && data.undoId);
      // 新名字可能刚在后端被记为临时学生：刷新候选名册，下一次输入就能带「临时」标记选到它
      fetchStudents();
    } catch (e) {
      error(e.message);
    }
    return;
  }
  const oldName = m._undoName !== undefined ? m._undoName : m.member_name;
  const oldRemark = m._undoRemark !== undefined ? m._undoRemark : m.remark;
  // 改名前这一行绑的学生（快照优先，没进过编辑态就用当前值）
  const oldRef = m._undoStudentId !== undefined
    ? m._undoStudentId
    : (m.student_id == null ? null : Number(m.student_id));
  const newName = m.member_name;
  const newRemark = m.remark;
  try {
    const body = { member_name: newName, remark: newRemark };
    // 只有「刚从名册选中的人」才带 id；手输姓名时留给后端按姓名解析。
    if (m._studentId != null) body.student_id = m._studentId;
    // 撤销随写请求一起发：后端同事务登记；改名的 newRef 由后端用解析出的 student_id 补。
    const specs = [];
    if (String(oldName ?? '') !== String(newName ?? '')) {
      specs.push({
        key: 'group_manage', type: 'cell_update',
        label: `member_name：「${oldName ?? ''}」→「${newName}」`,
        payload: { table: 'group_members', rowId: m.id, field: 'member_name', oldValue: oldName ?? '', newValue: newName, oldRef, newRef: '__SAVED_STUDENT_ID__' },
      })
    }
    if (String(oldRemark ?? '') !== String(newRemark ?? '')) {
      specs.push({
        key: 'group_manage', type: 'cell_update',
        label: `remark：「${oldRemark ?? ''}」→「${newRemark}」`,
        payload: { table: 'group_members', rowId: m.id, field: 'remark', oldValue: oldRemark ?? '', newValue: newRemark },
      })
    }
    const saved = await api(`/group-members/${m.id}`, {
      method: 'PUT',
      body: JSON.stringify({ ...body, _undoSpecs: specs }),
    });
    const ids = (saved && saved.undoIds) || []
    let si = 0
    if (String(oldName ?? '') !== String(newName ?? '')) {
      recordGroupUndo('group_members', m.id, 'member_name', oldName ?? '', newName, {
        oldRef,
        newRef: saved && saved.student_id != null ? Number(saved.student_id) : null,
      }, ids[si++])
    }
    if (String(oldRemark ?? '') !== String(newRemark ?? '')) recordGroupUndo('group_members', m.id, 'remark', oldRemark ?? '', newRemark, undefined, ids[si++])
    // 改名也可能产生新的临时学生（原名被替换）；刷新候选名册
    if (String(oldName ?? '') !== String(newName ?? '')) fetchStudents();
    m._undoName = undefined;
    m._undoRemark = undefined;
    m._undoStudentId = undefined;
    m._studentId = null;
  } catch (e) {
    m.member_name = oldName;
    m.remark = oldRemark;
    error(e.message);
  }
}

function removeMember(g, m) {
  const prev = captureMemberRows();
  if (m.id == null) {
    g.members = g.members.filter(x => x !== m);
    nextTick(() => playMemberFlip(prev));
    return;
  }
  doRemoveMember(g, m.id, prev);
}

async function doRemoveMember(g, id, prevRects) {
  const before = buildGroupSnapshot();
  const prev = prevRects || captureMemberRows();
  try {
    const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
    const saved = await api(`/group-members/${id}`, { method: 'DELETE', body: JSON.stringify({ _undoSpec: spec }) });
    await selectDim(activeDimId.value);
    recordGroupStructure(before, buildGroupSnapshot(), saved && saved.undoId);
    await nextTick();
    playMemberFlip(prev);
  } catch (e) {
    error(e.message);
  }
}

// ============ 删除确认 ============
const confirmMsg = ref(null);
const pendingDelete = ref(null);

async function doDelete() {
  const p = pendingDelete.value;
  if (!p) return;
  const isGroup = p.type === 'group';
  // 小组删除走 group_snapshot 撤销；维度删除走后端整包快照（见下）
  const before = isGroup ? buildGroupSnapshot() : null;
  let groupDeleteUndoId = null;
  try {
    if (p.type === 'dimension') {
      // 撤销随删除请求一起发：整包快照由后端在同事务里生成（前端写前拿不到 removed）。
      const spec = { key: 'group_manage', type: 'group_dimension_delete', label: `删除分组维度 #${p.id}`, payload: {} }
      const res = await api(`/dimensions/${p.id}`, { method: 'DELETE', body: JSON.stringify({ _undoSpec: spec }) });
      const removed = res?.removed;
      if (removed?.dimension) {
        // 维度删除原先完全不可撤销：删掉一个维度，其下所有小组/成员只能手工重建。
        // 后端把「维度行 + 小组行 + 成员行 + 删除前排序」整包带回，这里登记成一条命令。
        await recordUndoSpec({
          key: 'group_manage',
          type: 'group_dimension_delete',
          label: `删除分组维度「${removed.dimension.name || `#${removed.dimension.id}`}」`,
          payload: removed,
        }, res?.undoId);
      }
      // 当前维度已被删掉：不清空 activeDimId，loadAll 会去请求不存在的 id → 404，
      // 页面停在旧数据上还弹一条「维度不存在」。
      activeDimId.value = null;
    } else {
      // 小组删除的撤销快照由后端在同事务里生成，before 作 spec 发出。
      const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
      const saved = await api(`/groups/${p.id}`, { method: 'DELETE', body: JSON.stringify({ _undoSpec: spec }) });
      groupDeleteUndoId = saved && saved.undoId;
    }
    confirmMsg.value = null;
    pendingDelete.value = null;
    showSettings.value = false;
    success('删除成功');
    await loadAll();
    // 小组删除后再拉一次当前维度，确保快照取自最新结构
    if (isGroup) { await selectDim(activeDimId.value); recordGroupStructure(before, buildGroupSnapshot(), groupDeleteUndoId); }
    groupDeleteUndoId = null;
  } catch (e) {
    error(e.message);
  }
}

// ============ 智能分组入口 ============
// smartGroupMounted 保活：保持挂载以便关闭动画播放
const smartGroupMounted = ref(false);
const showSmartGroup = ref(false);
function onSmartGroup() {
  if (!activeDim.value) return error('请先选择分组维度');
  if (!active.value?.groups?.length) return error('当前维度还没有小组，请先添加小组');
  smartGroupMounted.value = true;
  showSmartGroup.value = true;
}

// 确认写入：清空该维度所有小组成员，按第 i 组写入 result.groups[i]，组长排最前
async function handleSmartGroupResult(result) {
  const groups = result && result.groups;
  if (!Array.isArray(groups)) return;
  const studentIds = result && result.studentIds;
  const before = buildGroupSnapshot();
  try {
    // before 作 spec 发出，后端在同事务里生成 after 快照并登记，前端跳过二次登记。
    const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
    const data = await api(`/dimensions/${activeDimId.value}/apply-grouping`, {
      method: 'POST',
      body: JSON.stringify({ groups, studentIds, _undoSpec: spec }),
    });
    showSmartGroup.value = false;
    dimensions.value = data.dimensions || [];
    if (data.dimension) active.value = { dimension: data.dimension, groups: data.groups };
    success('智能分组已应用');
    recordGroupStructure(before, buildGroupSnapshot(), data && data.undoId);
  } catch (e) {
    error(e.message);
  }
}

// 宿舍智能分组里点「转到学生表设置」：关掉弹窗去补性别，补完再回来排
function onGoStudentsFromSmartGroup() {
  showSmartGroup.value = false
  router.push({ path: '/students' }).catch((e) => { console.warn('[group] 跳转学生表失败', e) })
}

// ============ 导出（复用 ExportExcel 弹窗，选择导出的小组） ============
// exportMounted 保活：保持挂载以便关闭动画播放
const exportMounted = ref(false);
const exportVisible = ref(false);
// 传给导出弹窗的分组数据结构
const groupExportSource = computed(() => {
  if (!active.value) return null;
  return {
    title: `${active.value.dimension.name}-分组表`,
    leaderTitle: active.value.dimension.leader_title || '组长',
    groups: (active.value.groups || []).map(g => ({
      name: g.name,
      members: (g.members || []).map(m => ({ member_name: m.member_name, remark: m.remark }))
    }))
  };
});
async function openExport() {
  const groups = active.value && Array.isArray(active.value.groups) ? active.value.groups : []
  if (!active.value || groups.length === 0) { info('暂无小组可导出'); return }
  // 只有组名、没有任何成员时也视为空数据，避免弹出全是空表的导出面板
  const hasMembers = groups.some(g => Array.isArray(g.members) && g.members.length > 0)
  if (!hasMembers) { info('暂无小组成员可导出'); return }
  exportMounted.value = true;
  exportVisible.value = true;
}

// ============ 导入（小组 + 姓名 + 备注，写入当前维度） ============
const importVisible = ref(false);
const importMounted = ref(false);
watch(importVisible, (n) => { if (n) importMounted.value = true; });
const importFields = [{ name: '小组' }, { name: '姓名' }, { name: '备注' }];
// 空态里的「从表格批量导入」：预取导入弹窗 chunk 后打开（写入当前维度）
function openImportDialog() {
  prefetch(loadImportExcel);
  importVisible.value = true;
}
async function onImportData({ fields, rows, studentIds }) {
  importVisible.value = false;
  if (activeDimId.value == null) return;
  const before = buildGroupSnapshot();
  try {
    const spec = { key: 'group_manage', type: 'group_snapshot', label: '分组结构变更', payload: { oldValue: before } }
    const data = await api(`/dimensions/${activeDimId.value}/import`, {
      method: 'POST',
      body: JSON.stringify({ fields, rows, studentIds, _undoSpec: spec }),
    });
    dimensions.value = data.dimensions || [];
    if (data.dimension) active.value = { dimension: data.dimension, groups: data.groups };
    success(data.message || '导入成功');
    recordGroupStructure(before, buildGroupSnapshot(), data && data.undoId);
  } catch (e) {
    error(e.message);
  }
}

// 跨页定位：标题栏全局搜索点「分组」结果跳转 /group-manage?focus=dim:<dimId>:<groupId>。
// 组可能不在当前维度下：先切到其所属维度（异步加载），加载完成后再滚动并高亮该组卡片。
const route = useRoute()
const router = useRouter()
// 行定位宿主：显式传路由对象（身份稳定供 useRowFocus 记签名；不再经实例代理）
const rowFocusHost = createRowFocusHost(route, router)
;
let pendingDim = null;
function applyFocus() {
  applyRouteRowFocus(rowFocusHost, {
    parse: (key) => {
      const [tag, dimId, gid] = String(key).split(':');
      if (tag !== 'dim' || !gid) return null;
      // 以「当前详情是否已是目标维度」为准：activeDimId 在请求发出时就先改了，
      // 详情数据没回来前 active 还是旧维度，不能提前返回 gid 把 query 清掉。
      const currentDim = active.value && active.value.dimension ? active.value.dimension.id : null;
      if (String(currentDim) !== String(dimId)) {
        if (pendingDim !== String(dimId)) {
          pendingDim = String(dimId);
          selectDim(dimId); // 异步；本次返回 null，等维度加载后再由 helper 重试定位
        }
        return null;
      }
      pendingDim = null;
      return gid;
    }
  });
}

onMounted(async () => { await loadAll(); fetchStudents(); applyFocus(); openGroupSettingsFromTodo(); });
onActivated(applyFocus);
watch(() => route.query.focus, applyFocus);
</script>

<style scoped>
/* 内容面板的滚动条改由 CustomScrollbar 绘制，先把面板自己的两条原生滚动条收掉
   （纵向 + 横向都置 0）。
   scrollbar-width 会向下继承，所以再把卡片的滚动容器恢复成 auto ——
   卡片内表格仍保留原生横向滚动能力，纵向由各自的 compact 滚动条接管。 */
.grp-scroll {
  scrollbar-width: none;
}
.grp-scroll::-webkit-scrollbar {
  width: 0 !important;
  height: 0 !important;
}
.grp-scroll :deep(.app-custom-scroll) {
  scrollbar-width: auto;
}
/* 吸顶表头。不能沿用 .bg-surface —— glass 主题给它挂了 20px 圆角（那是给卡片/弹窗用的），
   十个 th 各自套一个就成了十个圆角块。这里只取它的底色 + 磨砂，不带圆角。 */
.mem-dragging {
  opacity: 0.35;
}
.grp-th {
  background: var(--color-surface);
  backdrop-filter: blur(14px) saturate(1.1);
  -webkit-backdrop-filter: blur(14px) saturate(1.1);
}
/* 小组卡片里的图标键：统一用 .btn-plain（无描边圆角方块，见 styles/utilities.css）。
   原来直接写 <button>，会被主题的 button 皮肤套上「描边 + 胶囊圆角」，
   在卡片头 / 表格行里看着像贴上去的异物。 */
.grp-btn {
  width: 24px;
  height: 24px;
  font-size: 14px;
}
.grp-btn-sm {
  width: 20px;
  height: 20px;
  font-size: 12px;
}
/* 删除类按钮 hover 变红（.dlg-close:hover 默认是普通文字色，这里要压过它） */
.grp-btn-del:hover {
  color: var(--color-danger-ink, var(--color-danger));
}
/* 成员拖拽：虚拟位置反馈线（上/下缘高亮） */
tbody tr[class*="drop-line"] td,
tbody tr.drop-before td,
tbody tr.drop-after td {
  position: relative;
}
tbody tr.drop-before td::before,
tbody tr.drop-after td::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--color-primary, #3b82f6);
  z-index: 1;
}
tbody tr.drop-before td::before { top: -1px; }
tbody tr.drop-after td::before { bottom: -1px; }
/* 落点 = 整行（与 GridView 的行落点框同构）：整行淡底 + 上下描边。
   判定改成「鼠标落在哪一行」之后，原来的上/下缘细线会指错位置，所以换成一整块的提示。 */
tbody tr.drop-at td {
  background: color-mix(in srgb, var(--color-primary, #3b82f6) 12%, transparent);
  box-shadow: inset 0 1px 0 var(--color-primary, #3b82f6), inset 0 -1px 0 var(--color-primary, #3b82f6);
}

/* 拖动中的行轻微半透明，作为手的反馈 */
tbody tr[class*="drop-line"] { transition: background-color .12s ease; }

/* ========== 滚动性能：砍掉本页多余的 backdrop-filter ==========
   行本身（tr / td）没有挂模糊，真正在拖慢滚动的是这两处：
   1) 每行有两个输入框（成员 / 备注）。glass 主题给所有 input 挂了
      blur(10px)（styles/theme-glass.css 表单控件段），几十行就是几十个
      模糊采样层；而输入框背后是已经模糊过的卡片面板，再糊一次肉眼看不出，
      属于纯浪费。
   2) 每张小组卡片是 .bg-surface，又叠在外层同样是 .bg-surface 的玻璃面板上。
      嵌套 backdrop-filter 要求浏览器把「模糊过的结果」再采样一遍，观感不变
      （模糊过的内容再模糊 ≈ 原样），但合成开销翻倍，整页滚动时每帧都要重算。
   去掉后底色 / 透明度 / 观感一致，只是少了一批合成层。
   glass2 的 input 本就没挂模糊，这两条对它无副作用。 */
.grp-card {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
.grp-card input {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
}
/* 吸顶表头的磨砂在 glass 主题下同样是白费的：--color-surface 是 92% 不透明
   （日/夜都是），背后内容本就透不上来，blur 看不见效果却要随滚动每帧重采样。
   glass2 的 --color-surface 更透（0.55），那层模糊还有遮盖作用，保留。 */
:root[data-theme="glass"] .grp-th {
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}
</style>