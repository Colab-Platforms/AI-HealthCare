const mongoose = require('mongoose');
const ActivityLog = require('../models/ActivityLog');
const User = require('../models/User');
const { withProfiles } = require('../modules/health-profile/services/profileReadService'); // health facts from HealthProfile (only source)
const HealthProfile = require('../modules/health-profile/models/HealthProfile');
const { userIdsMatching } = require('../modules/health-profile/services/profileReadService');
// A HealthProfile with an active (not resolved) condition named like diabetes.
const diabetesIn = (items) => ({ $anyElementTrue: [{ $map: { input: { $ifNull: [items, []] }, as: 'c', in: { $and: [{ $regexMatch: { input: { $ifNull: ['$$c.name', ''] }, regex: /diabet/i } }, { $ne: ['$$c.status', 'resolved'] }] } } }] });
const HAS_DIABETES = diabetesIn('$conditions.items');
const HAS_DIABETES_HP = diabetesIn('$hp.conditions.items');

// @desc    Get all activity logs (Admin only)
// @route   GET /api/activity
exports.getActivityLogs = async (req, res) => {
  try {
    const { 
      page = 1, 
      limit = 50, 
      category, 
      action, 
      userId, 
      search,
      startDate,
      endDate,
      hour
    } = req.query;

    console.log('🔍 Backend Received:', { page, limit, category, action, userId, search, startDate, endDate, hour });  // DEBUG LOG

    const query = {};

    if (category) query.category = category;
    if (action) query.action = action;
    if (userId) query.user = userId;

    if (startDate || endDate || hour) {
      query.timestamp = {};
      if (startDate) query.timestamp.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.timestamp.$lte = end;
      }
      
      // If hour is specified, filter by that specific hour
      if (hour !== undefined && hour !== null && hour !== '') {
        const hourNum = parseInt(hour);
        if (!isNaN(hourNum) && hourNum >= 0 && hourNum < 24) {
          // Use startDate if available, otherwise use today
          const baseDate = startDate ? new Date(startDate) : new Date();
          
          const startOfHour = new Date(baseDate);
          startOfHour.setHours(hourNum, 0, 0, 0);
          
          const endOfHour = new Date(baseDate);
          endOfHour.setHours(hourNum, 59, 59, 999);
          
          query.timestamp = {
            $gte: startOfHour,
            $lte: endOfHour
          };
          
          console.log('⏰ Hour Filter Applied:', { hour: hourNum, startOfHour, endOfHour });  // DEBUG LOG
        }
      }
    }

    console.log('📋 Final Query:', JSON.stringify(query, null, 2));  // DEBUG LOG

    if (search) {
      // Find users matching search term to filter logs
      const users = await User.find({
        $or: [
          { name: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
        ]
      }).select('_id');
      // Gender is a health fact: matched in HealthProfile (the only source).
      users.push(...((await userIdsMatching({ genderExact: search })) || []).map((_id) => ({ _id })));
      
      const userIds = users.map(u => u._id);
      query.$or = [
        { user: { $in: userIds } },
        { action: { $regex: search, $options: 'i' } }
      ];
    }

    const logs = await ActivityLog.find(query)
      .populate('user', 'name email profile.avatar')
      .sort({ timestamp: -1 })
      .skip((page - 1) * limit)
      .limit(parseInt(limit))
      .lean();

    const total = await ActivityLog.countDocuments(query);

    console.log('✅ Query Results:', { total, logsReturned: logs.length });  // DEBUG LOG

    res.json({
      success: true,
      logs,
      total,
      pages: Math.ceil(total / limit),
      currentPage: parseInt(page)
    });
  } catch (error) {
    console.error('Error fetching activity logs:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get activity stats for dashboard
// @route   GET /api/activity/stats
exports.getActivityStats = async (req, res) => {
  try {
    const { category, search, startDate, endDate } = req.query;
    
    // Build filter for stats
    const filter = {};
    if (category) filter.category = category;
    
    if (startDate || endDate) {
      filter.timestamp = {};
      if (startDate) filter.timestamp.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        filter.timestamp.$lte = end;
      }
    }

    if (search) {
      const users = await User.find({
        $or: [
          { name: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
        ]
      }).select('_id');
      // Gender is a health fact: matched in HealthProfile (the only source).
      users.push(...((await userIdsMatching({ genderExact: search })) || []).map((_id) => ({ _id })));
      const userIds = users.map(u => u._id);
      filter.$or = [
        { user: { $in: userIds } },
        { action: { $regex: search, $options: 'i' } }
      ];
    }

    const totalLogs = await ActivityLog.countDocuments(filter);
    const now = new Date();
    
    // Calculate Live Active Users (Currently active - last 5 minutes for real-time accuracy)
    // This matches how Clarity tracks "live" users
    // IMPORTANT: Live users are ALWAYS real-time (last 5 minutes), NOT affected by date filters
    const liveUsersThreshold = new Date(now.getTime() - (5 * 60 * 1000)); // Last 5 minutes
    const liveActiveUsersCount = await ActivityLog.distinct('user', { 
      timestamp: { $gte: liveUsersThreshold } 
    }).then(users => users.length);
    
    // Calculate Active Users (Unique users within the applied filters)
    // If no date filter is applied, default to last 24h for "active" users
    let activeUsersFilter = { ...filter };
    if (!filter.timestamp) {
      const activeUsersThreshold = new Date(now.getTime() - (24 * 60 * 60 * 1000));
      activeUsersFilter.timestamp = { $gte: activeUsersThreshold };
    }
    const activeUsersCount = await ActivityLog.distinct('user', activeUsersFilter).then(users => users.length);

    // Identify users active within the filter criteria to scope demographics
    const activeFilterUserIds = await ActivityLog.distinct('user', filter);

    // Demographic Intelligence (Gender & Diabetic Status - Scoped to filtered users)
    const [genderStats, diabeticStats] = await Promise.all([
      // Health facts come from HealthProfile (the only source).
      HealthProfile.aggregate([
        { $match: { user: { $in: activeFilterUserIds } } },
        { $group: { _id: '$basic.gender', count: { $sum: 1 } } }
      ]),
      HealthProfile.aggregate([
        { $match: { user: { $in: activeFilterUserIds } } },
        { $group: { _id: { $cond: [HAS_DIABETES, 'yes', 'no'] }, count: { $sum: 1 } } }
      ])
    ]);

    // Group by category
    const categoryStats = await ActivityLog.aggregate([
      { $match: filter },
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { count: -1 } }
    ]);

    // Activity over last 7 days vs previous 7 days (Respecting filters)
    const sevenDaysAgo = new Date(now.getTime() - (7 * 24 * 60 * 60 * 1000));
    const fourteenDaysAgo = new Date(now.getTime() - (14 * 24 * 60 * 60 * 1000));

    const [thisWeekCount, lastWeekCount] = await Promise.all([
      ActivityLog.countDocuments({ ...filter, timestamp: { $gte: sevenDaysAgo } }),
      ActivityLog.countDocuments({ ...filter, timestamp: { $gte: fourteenDaysAgo, $lt: sevenDaysAgo } })
    ]);

    console.log(`Stats DEBUG: Filter=${JSON.stringify(filter)} | TotalFound=${totalLogs}`);

    // Timeline stats (Adaptive logic: respects user date range, or defaults to 14 days)
    const { timestamp, ...filterWithoutTime } = filter;
    
    let windowStart = fourteenDaysAgo;
    let windowEnd = now;
    
    if (filter.timestamp) {
      if (filter.timestamp.$gte) windowStart = new Date(filter.timestamp.$gte);
      if (filter.timestamp.$lte) windowEnd = new Date(filter.timestamp.$lte);
    }

    const windowRangeDays = Math.max(1, Math.ceil((windowEnd - windowStart) / (1000 * 60 * 60 * 24)));

    const rawTimelineStats = await ActivityLog.aggregate([
      { $match: { ...filterWithoutTime, timestamp: { $gte: windowStart, $lte: windowEnd } } },
      {
        // Health facts come from HealthProfile (the only source).
        $lookup: {
          from: 'health_profiles',
          localField: 'user',
          foreignField: 'user',
          as: 'hp'
        }
      },
      { $unwind: { path: '$hp', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$timestamp" } },
          total: { $sum: 1 },
          diabetic: { $sum: { $cond: [HAS_DIABETES_HP, 1, 0] } },
          male: { $sum: { $cond: [{ $eq: ['$hp.basic.gender', 'male'] }, 1, 0] } },
          female: { $sum: { $cond: [{ $eq: ['$hp.basic.gender', 'female'] }, 1, 0] } }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // Fill missing days in the specific range
    const timelineStats = [];
    for (let i = 0; i <= windowRangeDays; i++) {
       const date = new Date(windowStart);
       date.setDate(date.getDate() + i);
       const dateStr = date.toISOString().split('T')[0];
       if (date > windowEnd) break;
       
       const found = rawTimelineStats.find(s => s._id === dateStr);
       timelineStats.push({
         _id: dateStr,
         total: found ? found.total : 0,
         diabetic: found ? found.diabetic : 0,
         male: found ? found.male : 0,
         female: found ? found.female : 0
       });
    }
    console.log(`Timeline DEBUG: Returned ${timelineStats.length} days | ActivePoints=${rawTimelineStats.length}`);

    // Hourly Visit Time Analytics (Peak Hours), in India time (IST) so the marketing team
    // can read the busy hour directly. `count` = app actions, `users` = different people.
    const hourlyStats = await ActivityLog.aggregate([
      { $match: filter },
      {
        $group: {
          _id: { $hour: { date: "$timestamp", timezone: "Asia/Kolkata" } },
          count: { $sum: 1 },
          people: { $addToSet: "$user" }
        }
      },
      { $project: { count: 1, users: { $size: "$people" } } },
      { $sort: { _id: 1 } }
    ]);

    // Fill missing hours (0-23)
    const completeHourlyStats = [];
    for (let hour = 0; hour < 24; hour++) {
      const found = hourlyStats.find(h => h._id === hour);
      completeHourlyStats.push({
        hour: `${hour.toString().padStart(2, '0')}:00`,
        count: found ? found.count : 0,
        users: found ? found.users : 0,
        hourNum: hour
      });
    }

    res.json({
      success: true,
      stats: {
        totalLogs,
        liveActiveUsersCount,  // Currently active (last 5 minutes) - matches Clarity
        activeUsersCount,      // Active in last 24 hours
        genderStats: genderStats || [],
        diabeticStats: diabeticStats || [],
        categoryStats: categoryStats || [],
        timelineStats: timelineStats || [],
        hourlyStats: completeHourlyStats || [],  // Peak visit hours
        thisWeekCount,
        lastWeekCount,
        trend: lastWeekCount <= 0 ? 100 : Math.round(((thisWeekCount - lastWeekCount) / lastWeekCount) * 100)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Export all activity logs as CSV (Admin only)
// @route   GET /api/activity/export
exports.exportActivityLogs = async (req, res) => {
  try {
    const { 
      category, 
      action, 
      userId, 
      search,
      startDate,
      endDate,
      hour
    } = req.query;

    console.log('📥 Export Request:', { category, action, userId, search, startDate, endDate, hour });

    const query = {};

    if (category) query.category = category;
    if (action) query.action = action;
    if (userId) query.user = userId;

    if (startDate || endDate || hour) {
      query.timestamp = {};
      if (startDate) query.timestamp.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        query.timestamp.$lte = end;
      }
      
      // If hour is specified, filter by that specific hour
      if (hour !== undefined && hour !== null && hour !== '') {
        const hourNum = parseInt(hour);
        if (!isNaN(hourNum) && hourNum >= 0 && hourNum < 24) {
          const baseDate = startDate ? new Date(startDate) : new Date();
          
          const startOfHour = new Date(baseDate);
          startOfHour.setHours(hourNum, 0, 0, 0);
          
          const endOfHour = new Date(baseDate);
          endOfHour.setHours(hourNum, 59, 59, 999);
          
          query.timestamp = {
            $gte: startOfHour,
            $lte: endOfHour
          };
        }
      }
    }

    if (search) {
      const users = await User.find({
        $or: [
          { name: { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
        ]
      }).select('_id');
      // Gender is a health fact: matched in HealthProfile (the only source).
      users.push(...((await userIdsMatching({ genderPrefix: search })) || []).map((_id) => ({ _id })));
      
      const userIds = users.map(u => u._id);
      query.$or = [
        { user: { $in: userIds } },
        { action: { $regex: search, $options: 'i' } }
      ];
    }

    // Fetch ALL logs without pagination
    const logs = await ActivityLog.find(query)
      .populate('user', 'name email profile.avatar profile.gender profile.isDiabetic')
      .sort({ timestamp: -1 })
      .lean();

    console.log(`📊 Export: Found ${logs.length} records`);

    // Convert to CSV format
    const csvHeaders = ['User Name', 'Email', 'Gender', 'Diabetic', 'Category', 'Action', 'Timestamp', 'IP Address'];
    const csvRows = logs.map(log => [
      log.user?.name || 'Guest User',
      log.user?.email || 'N/A',
      log.user?.profile?.gender || 'N/A',
      log.user?.profile?.isDiabetic === 'yes' ? 'Yes' : 'No',
      log.category || 'N/A',
      log.action?.replace(/_/g, ' ') || 'N/A',
      new Date(log.timestamp).toLocaleString(),
      log.metadata?.ip || 'N/A'
    ]);

    // Create CSV content
    const csvContent = [
      csvHeaders.join(','),
      ...csvRows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    ].join('\n');

    // Set response headers for file download
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="activity-logs-${new Date().toISOString().split('T')[0]}.csv"`);
    
    res.send(csvContent);
  } catch (error) {
    console.error('Error exporting activity logs:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Export all registered users as CSV (Admin only)
// @route   GET /api/activity/export-users
exports.exportUsers = async (req, res) => {
  try {
    const users = await User.find({})
      .select('name email phone role profile subscription createdAt isEmailVerified lastLogin')
      .sort({ createdAt: -1 })
      .lean().then(withProfiles);

    const headers = [
      'Name', 'Email', 'Phone', 'Role',
      'Gender', 'Age', 'Goal', 'Plan',
      'Email Verified', 'Signup Date', 'Last Login'
    ];

    const rows = users.map(u => [
      u.name || '',
      u.email || '',
      u.phone || '',
      u.role || 'user',
      u.profile?.gender || '',
      u.profile?.age || '',
      u.profile?.goal || '',
      u.subscription?.plan || 'free',
      u.isEmailVerified ? 'Yes' : 'No',
      u.createdAt ? new Date(u.createdAt).toISOString().split('T')[0] : '',
      u.lastLogin ? new Date(u.lastLogin).toISOString().replace('T', ' ').split('.')[0] : '',
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    ].join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="users-${new Date().toISOString().split('T')[0]}.csv"`);
    res.send(csvContent);
  } catch (error) {
    console.error('Error exporting users:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get live active users (last 5 minutes)
// @route   GET /api/activity/live-users
exports.getLiveActiveUsers = async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;

    // Get users active in last 5 minutes
    const liveUsersThreshold = new Date(new Date().getTime() - (5 * 60 * 1000));
    
    // Get distinct users with their latest activity
    const liveUsers = await ActivityLog.aggregate([
      { $match: { timestamp: { $gte: liveUsersThreshold } } },
      {
        $lookup: {
          from: 'users',
          localField: 'user',
          foreignField: '_id',
          as: 'userData'
        }
      },
      { $unwind: '$userData' },
      {
        $group: {
          _id: '$user',
          name: { $first: '$userData.name' },
          email: { $first: '$userData.email' },
          profilePicture: { $first: '$userData.profilePicture' },
          lastActivity: { $max: '$timestamp' },
          activityCount: { $sum: 1 }
        }
      },
      { $sort: { lastActivity: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: parseInt(limit) }
    ]);

    // Get total count
    const totalUsers = await ActivityLog.aggregate([
      { $match: { timestamp: { $gte: liveUsersThreshold } } },
      { $group: { _id: '$user' } },
      { $count: 'total' }
    ]);

    const total = totalUsers[0]?.total || 0;

    res.json({
      success: true,
      liveUsers,
      total,
      pages: Math.ceil(total / limit),
      currentPage: parseInt(page)
    });
  } catch (error) {
    console.error('Error fetching live active users:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get DAU (Daily Active Users) and MAU (Monthly Active Users)
// @route   GET /api/activity/dau-mau
exports.getDauMau = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const now = new Date();

    let todayStart, periodStart, periodEnd;

    if (startDate && endDate) {
      periodStart = new Date(startDate);
      periodEnd = new Date(endDate);
      periodEnd.setHours(23, 59, 59, 999);
      todayStart = new Date(periodEnd);
      todayStart.setHours(0, 0, 0, 0);
    } else {
      todayStart = new Date(now);
      todayStart.setHours(0, 0, 0, 0);
      periodStart = new Date(now.getTime() - (30 * 24 * 60 * 60 * 1000));
      periodEnd = now;
    }

    const sevenDaysAgoFromPeriod = new Date(periodEnd.getTime() - (7 * 24 * 60 * 60 * 1000));

    // Previous period for new-user growth comparison
    const prevPeriodStart = new Date(periodStart.getTime() - (periodEnd - periodStart));
    const prevPeriodEnd = new Date(periodStart);

    const [
      dauCount,
      mauCount,
      wauCount,
      totalUsers,
      newUsersInRange,
      newUsersPrevRange,
      signupTrend
    ] = await Promise.all([
      ActivityLog.distinct('user', { timestamp: { $gte: todayStart, $lte: periodEnd } }).then(u => u.length),
      ActivityLog.distinct('user', { timestamp: { $gte: periodStart, $lte: periodEnd } }).then(u => u.length),
      ActivityLog.distinct('user', { timestamp: { $gte: sevenDaysAgoFromPeriod, $lte: periodEnd } }).then(u => u.length),
      User.countDocuments({ role: { $nin: ['admin', 'superadmin'] } }),
      User.countDocuments({ createdAt: { $gte: periodStart, $lte: periodEnd }, role: { $nin: ['admin', 'superadmin'] } }),
      User.countDocuments({ createdAt: { $gte: prevPeriodStart, $lte: prevPeriodEnd }, role: { $nin: ['admin', 'superadmin'] } }),
      // Daily signup trend for the selected range
      User.aggregate([
        { $match: { createdAt: { $gte: periodStart, $lte: periodEnd }, role: { $nin: ['admin', 'superadmin'] } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            count: { $sum: 1 }
          }
        },
        { $sort: { _id: 1 } }
      ])
    ]);

    const retention = mauCount > 0 ? Math.round((dauCount / mauCount) * 100) : 0;
    const newUserGrowth = newUsersPrevRange > 0
      ? Math.round(((newUsersInRange - newUsersPrevRange) / newUsersPrevRange) * 100)
      : (newUsersInRange > 0 ? 100 : 0);

    res.json({
      success: true,
      metrics: {
        dau: dauCount,
        mau: mauCount,
        wau: wauCount,
        retention,
        totalUsers,
        newUsersInRange,
        newUserGrowth,
        signupTrend
      }
    });
  } catch (error) {
    console.error('Error fetching DAU/MAU:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// Days a user came back on, bucketed. "Retention" on the growth card is only
// DAU ÷ MAU; this is the per-user view: how many distinct days each user was
// active in the window, who the returning ones are, and what they use.
const RETURNING_BUCKETS = [
  { key: '1', label: '1 day only', min: 1, max: 1 },
  { key: '2-3', label: '2-3 days', min: 2, max: 3 },
  { key: '4-9', label: '4-9 days', min: 4, max: 9 },
  { key: '10-19', label: '10-19 days', min: 10, max: 19 },
  { key: '20+', label: '20+ days', min: 20, max: Infinity },
];
// Login/logout and system events aren't a feature anyone comes back for.
const NON_FEATURE_CATEGORIES = ['authentication', 'system'];
const RETURNING_MAX_RANGE_DAYS = 90;

// @desc    Returning users: distinct active days per user, who they are, top features
// @route   GET /api/activity/returning-users?startDate&endDate&minDays=4&page=1&limit=10
exports.getReturningUsers = async (req, res) => {
  try {
    const end = req.query.endDate ? new Date(req.query.endDate) : new Date();
    end.setHours(23, 59, 59, 999);
    const start = req.query.startDate ? new Date(req.query.startDate) : new Date(end.getTime() - 29 * 86400000);
    start.setHours(0, 0, 0, 0);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      return res.status(400).json({ success: false, message: 'Invalid startDate/endDate' });
    }
    if ((end - start) / 86400000 > RETURNING_MAX_RANGE_DAYS) {
      return res.status(400).json({ success: false, message: `Date range too large — max ${RETURNING_MAX_RANGE_DAYS} days` });
    }
    const minDays = Math.min(Math.max(parseInt(req.query.minDays, 10) || 4, 2), 90);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

    const staffIds = await User.distinct('_id', { role: { $in: ['admin', 'superadmin'] } });

    const [result] = await ActivityLog.aggregate([
      { $match: { timestamp: { $gte: start, $lte: end }, user: { $nin: staffIds } } },
      {
        $group: {
          _id: { user: '$user', category: '$category' },
          events: { $sum: 1 },
          days: { $addToSet: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp', timezone: 'Asia/Kolkata' } } },
          lastActive: { $max: '$timestamp' },
        },
      },
      {
        $group: {
          _id: '$_id.user',
          features: {
            $push: {
              $cond: [{ $in: ['$_id.category', NON_FEATURE_CATEGORIES] }, '$$REMOVE', { category: '$_id.category', events: '$events' }],
            },
          },
          events: { $sum: '$events' },
          daySets: { $push: '$days' },
          lastActive: { $max: '$lastActive' },
        },
      },
      {
        $project: {
          features: 1,
          events: 1,
          lastActive: 1,
          daysActive: { $size: { $reduce: { input: '$daySets', initialValue: [], in: { $setUnion: ['$$value', '$$this'] } } } },
        },
      },
      {
        $facet: {
          buckets: [{ $group: { _id: '$daysActive', users: { $sum: 1 } } }],
          returningTotal: [{ $match: { daysActive: { $gte: minDays } } }, { $count: 'n' }],
          featureSummary: [
            { $match: { daysActive: { $gte: minDays } } },
            { $unwind: '$features' },
            { $group: { _id: '$features.category', users: { $sum: 1 }, events: { $sum: '$features.events' } } },
            { $sort: { users: -1, events: -1 } },
          ],
          users: [
            { $match: { daysActive: { $gte: minDays } } },
            { $sort: { daysActive: -1, events: -1 } },
            { $skip: (page - 1) * limit },
            { $limit: limit },
            { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'u', pipeline: [{ $project: { name: 1, email: 1 } }] } },
            { $unwind: { path: '$u', preserveNullAndEmptyArrays: true } },
          ],
        },
      },
    ], { allowDiskUse: true });

    const byDays = result?.buckets || [];
    const buckets = RETURNING_BUCKETS.map((b) => ({
      key: b.key,
      label: b.label,
      users: byDays.filter((d) => d._id >= b.min && d._id <= b.max).reduce((sum, d) => sum + d.users, 0),
    }));
    const activeUsers = buckets.reduce((sum, b) => sum + b.users, 0);
    const returningUsers = result?.returningTotal?.[0]?.n || 0;

    res.json({
      success: true,
      range: { startDate: start.toISOString(), endDate: end.toISOString() },
      minDays,
      activeUsers,
      returningUsers,
      returningPercent: activeUsers > 0 ? Math.round((returningUsers / activeUsers) * 1000) / 10 : 0,
      buckets,
      featureSummary: (result?.featureSummary || []).map((f) => ({ category: f._id, users: f.users, events: f.events })),
      users: (result?.users || []).map((u) => ({
        userId: u._id,
        // Activity outlives a deleted account.
        name: u.u ? (u.u.name || 'Unknown') : 'Deleted user',
        email: u.u?.email || null,
        daysActive: u.daysActive,
        events: u.events,
        lastActive: u.lastActive,
        topFeatures: (u.features || []).sort((a, b) => b.events - a.events).slice(0, 3),
      })),
      pagination: { page, limit, total: returningUsers, totalPages: Math.ceil(returningUsers / limit) },
    });
  } catch (error) {
    console.error('Error fetching returning users:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get day-wise activity count (+ action breakdown) for one user for a given month
// @route   GET /api/activity/heatmap?month=YYYY-MM
exports.getUserActivityHeatmap = async (req, res) => {
  try {
    const { userId: requestedUserId, month } = req.query;
    const userId = String(req.user._id);

    if (requestedUserId && String(requestedUserId) !== userId) {
      return res.status(403).json({ success: false, message: 'You can only view your own activity heatmap' });
    }

    // Default to current month if not provided
    const now = new Date();
    const [year, mon] = month
      ? month.split('-').map(Number)
      : [now.getFullYear(), now.getMonth() + 1];

    if (!year || !mon || mon < 1 || mon > 12) {
      return res.status(400).json({ success: false, message: 'month must be in YYYY-MM format' });
    }

    const monthStart = new Date(year, mon - 1, 1, 0, 0, 0, 0);
    const monthEnd = new Date(year, mon, 0, 23, 59, 59, 999); // last day of month

    const raw = await ActivityLog.aggregate([
      {
        $match: {
          user: new mongoose.Types.ObjectId(userId),
          timestamp: { $gte: monthStart, $lte: monthEnd }
        }
      },
      {
        $group: {
          _id: {
            date: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
            action: '$action'
          },
          count: { $sum: 1 }
        }
      },
      {
        $group: {
          _id: '$_id.date',
          total: { $sum: '$count' },
          actions: { $push: { action: '$_id.action', count: '$count' } }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // Fill every day of the month, including days with zero activity
    const daysInMonth = monthEnd.getDate();
    const heatmap = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${year}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const found = raw.find(r => r._id === dateStr);
      heatmap.push({
        date: dateStr,
        count: found ? found.total : 0,
        actions: found ? found.actions : []
      });
    }

    res.json({
      success: true,
      userId,
      month: `${year}-${String(mon).padStart(2, '0')}`,
      heatmap
    });
  } catch (error) {
    console.error('Error fetching user activity heatmap:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Get feature stats with user breakdown (paginated)
// @route   GET /api/activity/feature-stats
exports.getFeatureStats = async (req, res) => {
  try {
    const { category, startDate, endDate, featureId, page = 1, limit = 5 } = req.query;
    
    // Convert to integers
    const pageNum = parseInt(page);
    const limitNum = parseInt(limit);
    
    console.log('🔍 getFeatureStats called:', { featureId, pageNum, limitNum, startDate, endDate });
    
    // Build match query
    const matchQuery = {};
    if (category) matchQuery.category = category;
    if (startDate || endDate) {
      matchQuery.timestamp = {};
      if (startDate) matchQuery.timestamp.$gte = new Date(startDate);
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        matchQuery.timestamp.$lte = end;
      }
    }

    // If specific feature requested, get user breakdown with pagination
    if (featureId) {
      matchQuery.category = featureId;

      // Get total count of UNIQUE USERS (not total activities)
      const uniqueUserCount = await ActivityLog.aggregate([
        { $match: matchQuery },
        {
          $group: {
            _id: '$user'
          }
        },
        {
          $count: 'total'
        }
      ]);

      const totalCount = uniqueUserCount.length > 0 ? uniqueUserCount[0].total : 0;
      const totalPages = Math.ceil(totalCount / limitNum);
      const skip = (pageNum - 1) * limitNum;

      console.log('📊 Pagination calc:', { totalCount, totalPages, skip, pageNum, limitNum });

      // Get paginated user breakdown with populated user data
      const userBreakdown = await ActivityLog.aggregate([
        { $match: matchQuery },
        {
          $lookup: {
            from: 'users',
            localField: 'user',
            foreignField: '_id',
            as: 'userData'
          }
        },
        { $unwind: { path: '$userData', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: '$user',
            userName: { $first: '$userData.name' },
            userEmail: { $first: '$userData.email' },
            count: { $sum: 1 },
            lastUsed: { $max: '$timestamp' }
          }
        },
        { $sort: { count: -1 } },
        { $skip: skip },
        { $limit: limitNum }
      ]);

      console.log('✅ User breakdown fetched:', { count: userBreakdown.length, totalPages, data: userBreakdown });

      return res.json({
        success: true,
        feature: featureId,
        totalCount,
        totalPages,
        currentPage: pageNum,
        limit: limitNum,
        userBreakdown
      });
    }

    // Get all features with top 3 users each
    const featureStats = await ActivityLog.aggregate([
      { $match: matchQuery },
      {
        $group: {
          _id: '$category',
          totalCount: { $sum: 1 },
          users: {
            $push: {
              userId: '$user',
              timestamp: '$timestamp'
            }
          }
        }
      },
      {
        $addFields: {
          // Count unique users
          uniqueUsers: { $size: { $setUnion: ['$users.userId'] } }
        }
      },
      { $sort: { totalCount: -1 } }
    ]);

    // Transform to include user details for top users
    const enrichedStats = await Promise.all(
      featureStats.map(async (feature) => {
        // Get top 3 users for this feature with populated user data
        const topUserDetails = await ActivityLog.aggregate([
          { $match: { category: feature._id, ...matchQuery } },
          {
            $lookup: {
              from: 'users',
              localField: 'user',
              foreignField: '_id',
              as: 'userData'
            }
          },
          { $unwind: { path: '$userData', preserveNullAndEmptyArrays: true } },
          {
            $group: {
              _id: '$user',
              userName: { $first: '$userData.name' },
              userEmail: { $first: '$userData.email' },
              count: { $sum: 1 },
              lastUsed: { $max: '$timestamp' }
            }
          },
          { $sort: { count: -1 } },
          { $limit: 3 }
        ]);

        return {
          _id: feature._id,
          count: feature.totalCount,
          uniqueUsers: feature.uniqueUsers,
          topUsers: topUserDetails
        };
      })
    );

    res.json({
      success: true,
      categoryStats: enrichedStats
    });
  } catch (error) {
    console.error('Get feature stats error:', error);
    res.status(500).json({ success: false, message: error.message });
  }
};
