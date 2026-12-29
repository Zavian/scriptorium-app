-- What both scripts begin with.
local job = JSON.decode([==[@JOB@]==])

local function say(answer)
  answer.scriptorium = job.nonce
  sendExternalMessage(answer)
end

local function newId()
  local id = ''
  for _ = 1, 32 do id = id .. string.format('%x', math.random(0, 15)) end
  return id
end

local function place(x, y, z, rx, ry, rz, sx, sy, sz)
  return { posX = x, posY = y, posZ = z, rotX = rx, rotY = ry, rotZ = rz, scaleX = sx, scaleY = sy, scaleZ = sz }
end

local function tableTop()
  local top = nil
  for _, hit in ipairs(Physics.cast({ origin = { 0, 100, 0 }, direction = { 0, -1, 0 }, max_distance = 200 })) do
    if hit.hit_object == Tables.getTableObject() then top = math.max(top or hit.point.y, hit.point.y) end
  end
  return top or 1
end

--- What came from the same map or page before, if it is still on the table.
local function madeBefore(memo)
  local found = nil
  for _, object in ipairs(getObjects()) do
    if object.memo == memo then found = object end
  end
  return found
end
